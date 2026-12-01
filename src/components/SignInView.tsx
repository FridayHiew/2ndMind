import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  Database,
  KeyRound,
  Lock,
  Mail,
  MessageSquareText,
  Send,
  ShieldCheck,
  User,
} from 'lucide-react';
import type { DatabaseEngineInfo } from '../types';

interface SignInViewProps {
  setupRequired: boolean;
  defaultEmail: string;
  databaseInfo: DatabaseEngineInfo | null;
  onLogin: (params: { email: string; password: string }) => Promise<void>;
  onClaimSetup: (params: {
    email: string;
    displayName: string;
    password: string;
  }) => Promise<void>;
  signingIn: boolean;
  error: string | null;
}

const HERO_IMAGE_PATH = '/src/assets/images/editorial_study_desk_1795417438205.jpg';

export function SignInView({
  setupRequired,
  defaultEmail,
  databaseInfo,
  onLogin,
  onClaimSetup,
  signingIn,
  error,
}: SignInViewProps) {
  const [imageError, setImageError] = useState(false);
  const [email, setEmail] = useState(defaultEmail || 'kenhiew03@gmail.com');
  const [displayName, setDisplayName] = useState('Ken Hiew');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultEmail) {
      setEmail(defaultEmail);
      const prefix = defaultEmail.split('@')[0];
      if (prefix) setDisplayName(prefix);
    }
  }, [defaultEmail]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setLocalError('请输入登录邮箱地址。');
      return;
    }
    if (!password || password.trim().length < 6) {
      setLocalError('密码长度至少需要 6 位字符。');
      return;
    }

    if (setupRequired) {
      if (password !== confirmPassword) {
        setLocalError('两次输入的密码不一致，请重新确认。');
        return;
      }
      await onClaimSetup({
        email: cleanEmail,
        displayName: displayName.trim() || cleanEmail.split('@')[0] || 'Admin',
        password,
      });
    } else {
      await onLogin({
        email: cleanEmail,
        password,
      });
    }
  };

  const displayErr = localError || error;

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#1A1918] flex flex-col">
      {/* Top Bar */}
      <header className="w-full border-b border-[#E5E2DC] bg-[#FAF9F6]">
        <div className="max-w-6xl mx-auto px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-editorial text-xl font-semibold tracking-tight text-[#1A1918] whitespace-nowrap shrink-0"
          >
            KnowledgeBot
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#5E5B56]">
            <a
              href="#pillars"
              className="hover:text-[#1A1918] transition-colors whitespace-nowrap shrink-0"
            >
              Library
            </a>
            <a
              href="#pillars"
              className="hover:text-[#1A1918] transition-colors whitespace-nowrap shrink-0"
            >
              Citations
            </a>
            <a
              href="#pillars"
              className="hover:text-[#1A1918] transition-colors whitespace-nowrap shrink-0"
            >
              Telegram
            </a>
            <a
              href="#privacy"
              className="hover:text-[#1A1918] transition-colors whitespace-nowrap shrink-0"
            >
              PostgreSQL
            </a>
          </nav>

          <div className="flex items-center gap-2 text-xs font-mono text-[#1B4332] bg-[#EEF4F0] border border-[#D4E4DA] px-3 py-1.5 rounded-md">
            <Database className="w-3.5 h-3.5" />
            <span>
              {databaseInfo?.postgresConnected
                ? 'PostgreSQL Connected'
                : 'PostgreSQL + Local DB'}
            </span>
          </div>
        </div>
      </header>

      {/* Main Editorial Split Hero */}
      <main id="top" className="flex-1">
        <section className="max-w-6xl mx-auto px-6 lg:px-10 py-12 lg:py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between py-1">
              <div>
                <p className="text-xs font-medium text-[#1B4332] tracking-wide mb-3">
                  Self-Hosted PostgreSQL &amp; Local JWT Edition
                </p>
                <h1 className="font-editorial text-3xl sm:text-4xl font-semibold tracking-tight text-[#1A1918] leading-[1.15] mb-4">
                  Your private notes &amp; smart reminders, powered by PostgreSQL.
                </h1>
                <p className="text-sm text-[#5E5B56] leading-relaxed max-w-xl mb-6">
                  零 Firebase 依赖版本：所有笔记、向量分块、聊天记录、马来西亚时区 (UTC+8) 智能待办与 Telegram 绑定均保存在你的本地 / PostgreSQL 数据库，采用服务端 scrypt 密码哈希与 JWT 认证。
                </p>

                {/* Inline Local Auth / First-Run Claim Card */}
                <form
                  onSubmit={(e) => void handleSubmit(e)}
                  className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-4 shadow-xs max-w-lg"
                >
                  <div className="flex items-center justify-between border-b border-[#E5E2DC] pb-3">
                    <div className="flex items-center gap-2">
                      {setupRequired ? (
                        <KeyRound className="w-4 h-4 text-[#1B4332]" />
                      ) : (
                        <Lock className="w-4 h-4 text-[#1B4332]" />
                      )}
                      <h2 className="text-sm font-semibold text-[#1A1918]">
                        {setupRequired
                          ? '首次运行：设置管理员登录密码'
                          : '本地管理员账号登录'}
                      </h2>
                    </div>
                    <span className="text-[11px] font-mono text-[#1B4332] bg-[#EEF4F0] px-2 py-0.5 rounded">
                      {setupRequired ? 'First-Run Claim' : 'scrypt + JWT'}
                    </span>
                  </div>

                  {setupRequired && (
                    <p className="text-xs text-[#5E5B56] bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg px-3 py-2 leading-relaxed">
                      检测到尚未配置 <code className="font-mono text-[#1B4332]">ADMIN_PASSCODE</code> 且首次初始化管理员密码。设置后将自动使用 <code className="font-mono">scrypt</code> 加密存储到数据库并绑定你现有的所有待办与 Telegram 记录。
                    </p>
                  )}

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                        管理员邮箱 (Admin Email)
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="kenhiew03@gmail.com"
                          className="w-full pl-9 pr-3 py-2 text-sm bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg focus:outline-none focus:border-[#1B4332]"
                        />
                      </div>
                    </div>

                    {setupRequired && (
                      <div>
                        <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                          显示名称 (Display Name)
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder="Ken Hiew"
                            className="w-full pl-9 pr-3 py-2 text-sm bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg focus:outline-none focus:border-[#1B4332]"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                        {setupRequired ? '设置登录密码 (至少 6 位)' : '登录密码 (Password)'}
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="password"
                          required
                          minLength={6}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="输入你的密码…"
                          className="w-full pl-9 pr-3 py-2 text-sm bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg focus:outline-none focus:border-[#1B4332]"
                        />
                      </div>
                    </div>

                    {setupRequired && (
                      <div>
                        <label className="block text-xs font-medium text-[#3E3C38] mb-1">
                          确认登录密码 (Confirm Password)
                        </label>
                        <div className="relative">
                          <ShieldCheck className="w-4 h-4 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            placeholder="再次输入密码…"
                            className="w-full pl-9 pr-3 py-2 text-sm bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg focus:outline-none focus:border-[#1B4332]"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {displayErr && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg"
                    >
                      {displayErr}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={signingIn}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    <span>
                      {signingIn
                        ? '正在验证…'
                        : setupRequired
                        ? '保存管理员密码并进入工作区'
                        : '登录工作区'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>
              </div>

              <div className="mt-8 pt-5 border-t border-[#E5E2DC] flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#5E5B56]">
                <span>PostgreSQL Persistence</span>
                <span aria-hidden="true">·</span>
                <span>Local scrypt + JWT Auth</span>
                <span aria-hidden="true">·</span>
                <span>Telegram Webhook Bot</span>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[320px] lg:min-h-[460px] rounded-xl overflow-hidden border border-[#E5E2DC] bg-[#F2F0EB]">
                {!imageError ? (
                  <img
                    src={HERO_IMAGE_PATH}
                    alt="Sunlit linen writing desk with an open archival notebook and forest-green fountain pen"
                    referrerPolicy="no-referrer"
                    onError={() => setImageError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-10 text-center bg-gradient-to-br from-[#F2F0EB] to-[#E9E6DE]">
                    <BookOpen className="w-10 h-10 text-[#1B4332] mb-3" />
                    <p className="font-editorial text-xl text-[#1A1918]">KnowledgeBot Archive</p>
                    <p className="text-sm text-[#5E5B56] mt-1">
                      Structured markdown notes &amp; contextual recall
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Three Editorial Pillars */}
        <section id="pillars" className="border-t border-[#E5E2DC] bg-white">
          <div className="max-w-6xl mx-auto px-6 lg:px-10 py-14">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
              <div>
                <div className="flex items-center gap-2.5 text-sm font-semibold text-[#1B4332] mb-3">
                  <BookOpen className="w-4 h-4" />
                  <span>01. PostgreSQL Library</span>
                </div>
                <h2 className="font-editorial text-xl font-semibold text-[#1A1918] mb-2.5">
                  Self-hosted storage on your Fedora server
                </h2>
                <p className="text-sm text-[#5E5B56] leading-relaxed">
                  Organize long-form markdown notes, collections, tags, and smart reminders directly in your own PostgreSQL database without external Firebase dependencies.
                </p>
              </div>

              <div>
                <div className="flex items-center gap-2.5 text-sm font-semibold text-[#1B4332] mb-3">
                  <MessageSquareText className="w-4 h-4" />
                  <span>02. Grounded Q&amp;A</span>
                </div>
                <h2 className="font-editorial text-xl font-semibold text-[#1A1918] mb-2.5">
                  Ask in plain language, verify every source
                </h2>
                <p className="text-sm text-[#5E5B56] leading-relaxed">
                  Hybrid semantic and keyword retrieval locates the most relevant passages across your library and produces answers with clickable citations that jump straight to the note.
                </p>
              </div>

              <div>
                <div className="flex items-center gap-2.5 text-sm font-semibold text-[#1B4332] mb-3">
                  <Send className="w-4 h-4" />
                  <span>03. Telegram on the Go</span>
                </div>
                <h2 className="font-editorial text-xl font-semibold text-[#1A1918] mb-2.5">
                  Your knowledge base &amp; alarm in your pocket
                </h2>
                <p className="text-sm text-[#5E5B56] leading-relaxed">
                  Pair your personal Telegram chat to capture notes, manage reminders with /edit and /done, and receive scheduled Malaysia-time digests.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Editorial Footer */}
      <footer id="privacy" className="border-t border-[#E5E2DC] bg-[#FAF9F6]">
        <div className="max-w-6xl mx-auto px-6 lg:px-10 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#5E5B56]">
          <span>KnowledgeBot — Self-Hosted PostgreSQL Edition</span>
          <span>Local scrypt + JWT authentication · Verified webhook security</span>
        </div>
      </footer>
    </div>
  );
}
