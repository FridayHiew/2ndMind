import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import {
  PRIMARY_OWNER_UID,
  ensureOrUpdateAdminUser,
  getPrimaryAdminUser,
  type StoredUserRecord,
} from './store.ts';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  name: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

const UID_REGEX = /^[a-zA-Z0-9_\-]{1,128}$/;

function loadOrCreateJwtSecretBytes(): Uint8Array {
  const envJwtSecret = (process.env.JWT_SECRET || '').trim();
  if (envJwtSecret) {
    return Buffer.from(envJwtSecret, 'utf-8');
  }
  try {
    const dataDir = path.resolve(process.cwd(), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const keyFile = path.resolve(dataDir, 'jwt_secret.key');
    if (fs.existsSync(keyFile)) {
      const existingHex = fs.readFileSync(keyFile, 'utf-8').trim();
      if (existingHex.length >= 64) {
        return Buffer.from(existingHex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32);
  }
}

const jwtKeyBytes = loadOrCreateJwtSecretBytes();

export function getConfiguredAdminEmail(): string {
  const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (envEmail) return envEmail;
  const existing = getPrimaryAdminUser();
  return existing?.email || 'kenhiew03@gmail.com';
}

export function getConfiguredEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

export function isInitialAdminSetupRequired(): boolean {
  if (getConfiguredEnvPasscode().length > 0) {
    return false;
  }
  const existing = getPrimaryAdminUser();
  return !existing || !existing.passwordHash;
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyEnvPasscodeConstantTime(candidate: string, expected: string): boolean {
  if (!expected) return false;
  const a = crypto.createHash('sha256').update(candidate, 'utf-8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf-8').digest();
  return crypto.timingSafeEqual(a, b);
}

export async function signLocalJwt(user: AuthenticatedUser): Promise<string> {
  return await new SignJWT({
    email: user.email,
    name: user.name,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.uid)
    .setIssuedAt()
    .setExpirationTime('14d')
    .sign(jwtKeyBytes);
}

export function claimInitialAdminCredentials(params: {
  email?: string;
  displayName?: string;
  password: string;
}): StoredUserRecord {
  if (!isInitialAdminSetupRequired()) {
    throw new Error('Admin account has already been claimed or configured via ADMIN_PASSCODE.');
  }
  const cleanPassword = params.password.trim();
  if (cleanPassword.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const email = (params.email || getConfiguredAdminEmail()).trim().toLowerCase();
  const displayName = (params.displayName || email.split('@')[0] || 'Admin').trim();
  const passwordHash = hashPasswordScrypt(cleanPassword);

  return ensureOrUpdateAdminUser({
    email,
    displayName,
    passwordHash,
  });
}

export function authenticateAdminCredentials(params: {
  email?: string;
  password: string;
}): StoredUserRecord {
  const candidatePass = params.password || '';
  const envPasscode = getConfiguredEnvPasscode();
  const targetEmail = getConfiguredAdminEmail();
  const providedEmail = (params.email || targetEmail).trim().toLowerCase();

  if (providedEmail !== targetEmail) {
    throw new Error('Invalid email or password.');
  }

  if (envPasscode.length > 0) {
    if (!verifyEnvPasscodeConstantTime(candidatePass, envPasscode)) {
      throw new Error('Invalid email or password.');
    }
    return ensureOrUpdateAdminUser({
      email: targetEmail,
      displayName: targetEmail.split('@')[0] || 'Admin',
    });
  }

  const existing = getPrimaryAdminUser();
  if (!existing || !existing.passwordHash) {
    throw new Error('Initial admin setup is required before signing in.');
  }

  if (!verifyPasswordScrypt(candidatePass, existing.passwordHash)) {
    throw new Error('Invalid email or password.');
  }

  return existing;
}

export function updateAdminAccountCredentials(params: {
  displayName?: string;
  newPassword?: string;
}): StoredUserRecord {
  const existing = getPrimaryAdminUser();
  const email = existing?.email || getConfiguredAdminEmail();
  const displayName =
    typeof params.displayName === 'string' && params.displayName.trim()
      ? params.displayName.trim().slice(0, 120)
      : existing?.displayName || email.split('@')[0] || 'Admin';

  let passwordHash: string | undefined;
  if (typeof params.newPassword === 'string' && params.newPassword.trim()) {
    if (params.newPassword.trim().length < 6) {
      throw new Error('新密码长度至少需要 6 个字符 (Password must be at least 6 characters).');
    }
    passwordHash = hashPasswordScrypt(params.newPassword.trim());
  }

  return ensureOrUpdateAdminUser({
    email,
    displayName,
    passwordHash,
  });
}

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Invalid authentication token.' });
      return;
    }

    const { payload } = await jwtVerify(token, jwtKeyBytes, {
      algorithms: ['HS256'],
    });

    const uid = typeof payload.sub === 'string' ? payload.sub : PRIMARY_OWNER_UID;
    const email =
      typeof payload.email === 'string' ? payload.email : getConfiguredAdminEmail();
    const name =
      typeof payload.name === 'string' ? payload.name : email.split('@')[0] || 'User';

    if (!uid || !UID_REGEX.test(uid)) {
      res.status(401).json({ error: 'Invalid user identifier in token.' });
      return;
    }

    req.user = { uid, email, name };
    next();
  } catch {
    res.status(401).json({ error: 'Session expired or invalid token. Please sign in again.' });
  }
}
