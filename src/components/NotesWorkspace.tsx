import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bold,
  BookOpen,
  Check,
  CheckSquare,
  Code,
  Download,
  Eye,
  FileText,
  Heading2,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  Paperclip,
  Pin,
  Plus,
  Quote,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  clipWebUrlApi,
  downloadAttachmentFile,
  fetchAttachmentBlobUrl,
  uploadNoteAttachmentApi,
} from '../services/api';
import { LIMITS, type Note, type NoteAttachment } from '../types';

interface NotesWorkspaceProps {
  notes: Note[];
  collections: string[];
  selectedCollection: string;
  selectedNoteId: string | null;
  loadingNotes: boolean;
  onSelectNote: (noteId: string | null) => void;
  onCreateNote: (collection?: string) => Promise<void>;
  onCreateNoteWithAttachment: (params: {
    title: string;
    content: string;
    collection: string;
    tags: string[];
    attachments: NoteAttachment[];
  }) => Promise<void>;
  onSaveNote: (
    noteId: string,
    payload: {
      title: string;
      content: string;
      collection: string;
      tags: string[];
      attachments: NoteAttachment[];
    }
  ) => Promise<void>;
  onTogglePin: (noteId: string, pinned: boolean) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onLoadSamples: () => Promise<void>;
  onAskAboutNote: (noteTitle: string) => void;
  onNotify: (message: string) => void;
}

type EditorMode = 'write' | 'split' | 'preview';

const ACCEPTED_FILE_TYPES =
  '.pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,.doc,.pptx,.ppt,.txt,.md,.markdown';

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('#')
  );
}

function formatDateShort(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function NotesWorkspace({
  notes,
  collections,
  selectedCollection,
  selectedNoteId,
  loadingNotes,
  onSelectNote,
  onCreateNote,
  onCreateNoteWithAttachment,
  onSaveNote,
  onTogglePin,
  onDeleteNote,
  onLoadSamples,
  onAskAboutNote,
  onNotify,
}: NotesWorkspaceProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'title'>('recent');
  const [editorMode, setEditorMode] = useState<EditorMode>('write');

  // Editor controlled draft state
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftCollection, setDraftCollection] = useState('General');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftAttachments, setDraftAttachments] = useState<NoteAttachment[]>([]);
  const [tagInput, setTagInput] = useState('');

  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved'>('idle');
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [clipUrlInput, setClipUrlInput] = useState('');
  const [clippingUrl, setClippingUrl] = useState(false);
  const [showUrlClipper, setShowUrlClipper] = useState(false);
  const [previewImage, setPreviewImage] = useState<{
    fileName: string;
    url: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [mobileShowEditor, setMobileShowEditor] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachFileInputRef = useRef<HTMLInputElement | null>(null);
  const newNoteFileInputRef = useRef<HTMLInputElement | null>(null);
  const loadedNoteIdRef = useRef<string | null>(null);
  const loadedUpdatedAtRef = useRef<number>(0);
  const dirtyRevisionRef = useRef<number>(0);
  const autoSaveTimerRef = useRef<number | null>(null);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = notes.filter((n) => {
      if (selectedCollection !== 'all' && n.collection !== selectedCollection) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q)) ||
        n.collection.toLowerCase().includes(q) ||
        (n.attachments || []).some((a) => a.fileName.toLowerCase().includes(q))
      );
    });

    if (sortBy === 'title') {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [notes, selectedCollection, searchQuery, sortBy]);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === selectedNoteId) || null,
    [notes, selectedNoteId]
  );

  // Sync draft state when selecting a different note or when external Telegram sync updates the note
  useEffect(() => {
    if (!activeNote) {
      loadedNoteIdRef.current = null;
      loadedUpdatedAtRef.current = 0;
      setSaveState('idle');
      return;
    }
    const isDifferentNote = loadedNoteIdRef.current !== activeNote.id;
    const isExternalSyncUpdate =
      !isDifferentNote &&
      activeNote.updatedAtMs > loadedUpdatedAtRef.current &&
      saveState === 'saved';

    if (isDifferentNote || isExternalSyncUpdate) {
      if (isDifferentNote && autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      loadedNoteIdRef.current = activeNote.id;
      loadedUpdatedAtRef.current = activeNote.updatedAtMs;
      setDraftTitle(activeNote.title);
      setDraftContent(activeNote.content);
      setDraftCollection(activeNote.collection);
      setDraftTags(activeNote.tags);
      setDraftAttachments(activeNote.attachments || []);
      if (isDifferentNote) {
        setTagInput('');
        setUploadError(null);
        setConfirmDeleteId(null);
      }
      setSaveState('saved');
    }
  }, [activeNote, saveState]);

  // Auto-select first note when notes load and nothing is selected
  useEffect(() => {
    if (!selectedNoteId && filteredNotes.length > 0) {
      onSelectNote(filteredNotes[0].id);
    }
  }, [filteredNotes, selectedNoteId, onSelectNote]);

  const commitSave = async (
    noteId: string,
    title: string,
    content: string,
    col: string,
    tags: string[],
    attachments: NoteAttachment[]
  ) => {
    const saveRevision = dirtyRevisionRef.current;
    setSaveState('saving');
    try {
      await onSaveNote(noteId, {
        title: title.trim() || 'Untitled Note',
        content,
        collection: col,
        tags,
        attachments,
      });
      if (dirtyRevisionRef.current === saveRevision) {
        loadedUpdatedAtRef.current = Date.now();
        setSaveState('saved');
      }
    } catch {
      setSaveState('dirty');
    }
  };

  const scheduleAutoSave = (
    noteId: string,
    title: string,
    content: string,
    col: string,
    tags: string[],
    attachments: NoteAttachment[]
  ) => {
    dirtyRevisionRef.current += 1;
    setSaveState('dirty');
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      void commitSave(noteId, title, content, col, tags, attachments);
    }, 1100);
  };

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, []);

  const handleManualSave = async () => {
    if (!activeNote) return;
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    await commitSave(
      activeNote.id,
      draftTitle,
      draftContent,
      draftCollection,
      draftTags,
      draftAttachments
    );
  };

  const handleAddTag = (raw: string) => {
    if (!activeNote) return;
    const cleaned = raw.trim().replace(/^#/, '').slice(0, LIMITS.MAX_TAG_LEN);
    if (!cleaned || draftTags.length >= LIMITS.MAX_TAGS) {
      setTagInput('');
      return;
    }
    if (draftTags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setTagInput('');
      return;
    }
    const next = [...draftTags, cleaned];
    setDraftTags(next);
    setTagInput('');
    scheduleAutoSave(
      activeNote.id,
      draftTitle,
      draftContent,
      draftCollection,
      next,
      draftAttachments
    );
  };

  const handleRemoveTag = (tagToRemove: string) => {
    if (!activeNote) return;
    const next = draftTags.filter((t) => t !== tagToRemove);
    setDraftTags(next);
    scheduleAutoSave(
      activeNote.id,
      draftTitle,
      draftContent,
      draftCollection,
      next,
      draftAttachments
    );
  };

  const handleAttachFileToActiveNote = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeNote) return;

    if (file.size > LIMITS.MAX_FILE_BYTES) {
      setUploadError(`"${file.name}" exceeds the 15 MB per-document limit.`);
      return;
    }

    if (draftAttachments.length >= LIMITS.MAX_ATTACHMENTS) {
      setUploadError('Maximum 10 attachments per note reached.');
      return;
    }

    setUploadingFile(true);
    setUploadError(null);
    try {
      const { attachment, extractedMarkdown } = await uploadNoteAttachmentApi(
        file,
        activeNote.id
      );

      const nextAttachments = [...draftAttachments, attachment];
      const sectionHeader = `### Attached Reference: ${attachment.fileName} (${attachment.fileType.toUpperCase()})`;
      const nextContent = draftContent.trim()
        ? `${draftContent.trim()}\n\n---\n\n${sectionHeader}\n\n${extractedMarkdown}`
        : `${sectionHeader}\n\n${extractedMarkdown}`;

      const nextTitle =
        !draftTitle.trim() || draftTitle.trim() === 'Untitled Note'
          ? file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')
          : draftTitle;

      const nextTags = draftTags.some((t) => t.toLowerCase() === attachment.fileType)
        ? draftTags
        : [...draftTags, attachment.fileType].slice(0, LIMITS.MAX_TAGS);

      setDraftTitle(nextTitle);
      setDraftContent(nextContent);
      setDraftTags(nextTags);
      setDraftAttachments(nextAttachments);

      await commitSave(
        activeNote.id,
        nextTitle,
        nextContent,
        draftCollection,
        nextTags,
        nextAttachments
      );
      onNotify(`Attached and indexed "${attachment.fileName}"`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to attach document.');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleCreateNewNoteFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > LIMITS.MAX_FILE_BYTES) {
      setUploadError(`"${file.name}" exceeds the 15 MB per-document limit.`);
      return;
    }

    setUploadingFile(true);
    setUploadError(null);
    try {
      const { attachment, extractedMarkdown } = await uploadNoteAttachmentApi(file);
      const cleanTitle =
        file.name
          .replace(/\.[^.]+$/, '')
          .replace(/[_-]+/g, ' ')
          .trim() || file.name;
      const targetCol = selectedCollection === 'all' ? 'General' : selectedCollection;
      const content = `### Attached Reference: ${attachment.fileName} (${attachment.fileType.toUpperCase()})\n\n${extractedMarkdown}`;

      await onCreateNoteWithAttachment({
        title: cleanTitle,
        content,
        collection: targetCol,
        tags: [attachment.fileType],
        attachments: [attachment],
      });
      setMobileShowEditor(true);
      onNotify(`Created note from "${attachment.fileName}"`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload document.');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleClipWebUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = clipUrlInput.trim();
    if (!url || clippingUrl) return;
    setClippingUrl(true);
    setUploadError(null);
    try {
      const clipped = await clipWebUrlApi(url);
      const targetCol = selectedCollection === 'all' ? 'General' : selectedCollection;
      await onCreateNoteWithAttachment({
        title: clipped.title,
        content: clipped.markdownContent,
        collection: targetCol,
        tags: ['webclip'],
        attachments: [],
      });
      setClipUrlInput('');
      setShowUrlClipper(false);
      setMobileShowEditor(true);
      onNotify(`🔗 已抓取并收藏网页：《${clipped.title}》`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to clip webpage URL.');
    } finally {
      setClippingUrl(false);
    }
  };

  const handleRemoveAttachment = (attId: string) => {
    if (!activeNote) return;
    const next = draftAttachments.filter((a) => a.id !== attId);
    setDraftAttachments(next);
    scheduleAutoSave(
      activeNote.id,
      draftTitle,
      draftContent,
      draftCollection,
      draftTags,
      next
    );
  };

  const handlePreviewImageAttachment = async (att: NoteAttachment) => {
    try {
      const url = await fetchAttachmentBlobUrl(att.id);
      setPreviewImage({ fileName: att.fileName, url });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not preview image.');
    }
  };

  const closePreviewImage = () => {
    if (previewImage) {
      URL.revokeObjectURL(previewImage.url);
      setPreviewImage(null);
    }
  };

  const insertMarkdown = (before: string, after = '', placeholder = '') => {
    if (!activeNote) return;
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = draftContent.slice(start, end) || placeholder;
    const updated =
      draftContent.slice(0, start) + before + selected + after + draftContent.slice(end);
    setDraftContent(updated);
    scheduleAutoSave(
      activeNote.id,
      draftTitle,
      updated,
      draftCollection,
      draftTags,
      draftAttachments
    );
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      const cursorEnd = cursorStart + selected.length;
      el.setSelectionRange(cursorStart, cursorEnd);
    });
  };

  const handleExportMarkdown = () => {
    if (!activeNote) return;
    const frontmatter = [
      '---',
      `title: "${draftTitle.replace(/"/g, '\\"')}"`,
      `collection: "${draftCollection}"`,
      `tags: [${draftTags.map((t) => `"${t}"`).join(', ')}]`,
      `attachments: [${draftAttachments.map((a) => `"${a.fileName}"`).join(', ')}]`,
      '---',
      '',
    ].join('\n');
    const blob = new Blob([`${frontmatter}${draftContent}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${
      (draftTitle || 'note')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'note'
    }.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSeedClick = async () => {
    setSeeding(true);
    try {
      await onLoadSamples();
    } finally {
      setSeeding(false);
    }
  };

  const liveWordCount = useMemo(() => {
    const t = draftContent.trim();
    return t ? t.split(/\s+/).length : 0;
  }, [draftContent]);

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden bg-[#FAF9F6]">
      {/* Hidden File Inputs */}
      <input
        ref={attachFileInputRef}
        type="file"
        accept={ACCEPTED_FILE_TYPES}
        onChange={(e) => void handleAttachFileToActiveNote(e)}
        className="hidden"
      />
      <input
        ref={newNoteFileInputRef}
        type="file"
        accept={ACCEPTED_FILE_TYPES}
        onChange={(e) => void handleCreateNewNoteFromFile(e)}
        className="hidden"
      />

      {/* Master Note Index Pane */}
      <section
        className={`${
          mobileShowEditor ? 'hidden md:flex' : 'flex'
        } w-full md:w-80 lg:w-[320px] shrink-0 border-r border-[#E5E2DC] bg-[#FAF9F6] flex-col min-h-0`}
      >
        <div className="p-3.5 border-b border-[#E5E2DC] space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[#8A867E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter notes, tags, files…"
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-[#E5E2DC] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
            />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => newNoteFileInputRef.current?.click()}
              disabled={uploadingFile || clippingUrl}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1B4332] bg-white border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {uploadingFile ? '解析文件中…' : '上传 PDF/文档 (<15MB)'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowUrlClipper((prev) => !prev)}
              disabled={uploadingFile || clippingUrl}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#1B4332] bg-white border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">🔗 收藏网页链接</span>
            </button>
          </div>

          {showUrlClipper && (
            <form onSubmit={(e) => void handleClipWebUrl(e)} className="flex items-center gap-1.5">
              <input
                type="url"
                value={clipUrlInput}
                onChange={(e) => setClipUrlInput(e.target.value)}
                placeholder="https://example.com/article…"
                required
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-[#D5D1C8] rounded-lg text-[#1A1918] placeholder:text-[#8A867E] focus:outline-none focus:border-[#1B4332]"
              />
              <button
                type="submit"
                disabled={clippingUrl || !clipUrlInput.trim()}
                className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
              >
                {clippingUrl ? '抓取中…' : '抓取'}
              </button>
            </form>
          )}

          <div className="flex items-center justify-between text-xs text-[#5E5B56]">
            <span className="font-mono tabular-nums">
              {filteredNotes.length} {filteredNotes.length === 1 ? 'note' : 'notes'}
            </span>
            <div className="flex items-center gap-1 bg-[#F2F0EB] p-0.5 rounded-md">
              <button
                type="button"
                onClick={() => setSortBy('recent')}
                className={`px-2 py-0.5 rounded text-xs transition-colors cursor-pointer whitespace-nowrap ${
                  sortBy === 'recent'
                    ? 'bg-white text-[#1A1918] font-medium'
                    : 'text-[#5E5B56] hover:text-[#1A1918]'
                }`}
              >
                Recent
              </button>
              <button
                type="button"
                onClick={() => setSortBy('title')}
                className={`px-2 py-0.5 rounded text-xs transition-colors cursor-pointer whitespace-nowrap ${
                  sortBy === 'title'
                    ? 'bg-white text-[#1A1918] font-medium'
                    : 'text-[#5E5B56] hover:text-[#1A1918]'
                }`}
              >
                A–Z
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Note Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#E5E2DC]/70">
          {loadingNotes ? (
            <div className="p-4 space-y-4">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="space-y-2 animate-pulse">
                  <div className="h-4 bg-[#E9E6DE] rounded w-3/4" />
                  <div className="h-3 bg-[#E9E6DE] rounded w-full" />
                  <div className="h-3 bg-[#E9E6DE] rounded w-1/2" />
                </div>
              ))}
            </div>
          ) : filteredNotes.length === 0 ? (
            <div className="p-6 text-center">
              <BookOpen className="w-7 h-7 text-[#8A867E] mx-auto mb-3" />
              <p className="text-sm font-medium text-[#1A1918] mb-1">
                {searchQuery ? 'No matching notes' : 'Your archive is empty'}
              </p>
              <p className="text-xs text-[#5E5B56] leading-relaxed mb-4">
                {searchQuery
                  ? 'Try clearing your search filter or check another collection.'
                  : 'Create a markdown note, upload a document/image (<15MB), or load starter notes.'}
              </p>
              {!searchQuery && (
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void onCreateNote(
                        selectedCollection === 'all' ? 'General' : selectedCollection
                      )
                    }
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New Blank Note</span>
                  </button>
                  {notes.length === 0 && (
                    <button
                      type="button"
                      onClick={() => void handleSeedClick()}
                      disabled={seeding}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1B4332] bg-white border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{seeding ? 'Loading samples…' : 'Load Sample Notes'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            filteredNotes.map((note) => {
              const isSelected = note.id === selectedNoteId;
              const attachCount = note.attachments?.length || 0;
              return (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => {
                    onSelectNote(note.id);
                    setMobileShowEditor(true);
                  }}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer block ${
                    isSelected ? 'bg-white' : 'hover:bg-[#F2F0EB]/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-1">
                    <h3
                      className={`text-sm leading-snug line-clamp-1 ${
                        isSelected
                          ? 'font-semibold text-[#1B4332]'
                          : 'font-medium text-[#1A1918]'
                      }`}
                    >
                      {note.title}
                    </h3>
                    {note.pinned && (
                      <Pin className="w-3.5 h-3.5 text-[#1B4332] shrink-0 mt-0.5" />
                    )}
                  </div>
                  <p className="text-xs text-[#5E5B56] line-clamp-2 leading-relaxed mb-2">
                    {note.excerpt || 'Empty note — click to start writing.'}
                  </p>
                  <div className="flex items-center gap-1.5 text-[11px] text-[#7A766F] truncate">
                    <span className="truncate">{note.collection}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{note.wordCount}w</span>
                    {attachCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-[#1B4332]">
                          {attachCount} {attachCount === 1 ? 'file' : 'files'}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDateShort(note.updatedAtMs)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Active Editorial Editor & Reader Sheet */}
      <section
        className={`${
          mobileShowEditor ? 'flex' : 'hidden md:flex'
        } flex-1 flex-col min-w-0 bg-white`}
      >
        {!activeNote ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center">
            <h2 className="font-editorial text-2xl font-semibold text-[#1A1918] mb-2">
              Select a note or upload a document
            </h2>
            <p className="text-sm text-[#5E5B56] max-w-md mb-6">
              Upload PDF (.pdf), Images, Word (.docx), PowerPoint (.pptx), Text (.txt), or Markdown (.md) files under 15 MB, or clip any web URL—KnowledgeBot extracts and indexes their content automatically.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() =>
                  void onCreateNote(
                    selectedCollection === 'all' ? 'General' : selectedCollection
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New Note</span>
              </button>
              <button
                type="button"
                onClick={() => newNoteFileInputRef.current?.click()}
                disabled={uploadingFile}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[#1B4332] bg-[#FAF9F6] border border-[#D5D1C8] hover:border-[#1B4332] rounded-lg transition-colors cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>{uploadingFile ? 'Uploading…' : 'Upload Document (<15MB)'}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Editor Utility Toolbar */}
            <div className="px-6 py-3 border-b border-[#E5E2DC] flex flex-wrap items-center justify-between gap-3 bg-[#FAF9F6]/60">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileShowEditor(false)}
                  className="md:hidden px-2.5 py-1 text-xs font-medium text-[#1B4332] bg-white border border-[#E5E2DC] rounded-md cursor-pointer whitespace-nowrap"
                >
                  All Notes
                </button>
                <div className="flex items-center gap-1 bg-[#F2F0EB] p-1 rounded-lg">
                  {(['write', 'split', 'preview'] as EditorMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setEditorMode(mode)}
                      className={`px-3 py-1 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer whitespace-nowrap ${
                        editorMode === mode
                          ? 'bg-white text-[#1A1918]'
                          : 'text-[#5E5B56] hover:text-[#1A1918]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-[#5E5B56] mr-1">
                  {uploadingFile
                    ? 'Extracting file…'
                    : saveState === 'saving'
                    ? 'Saving & indexing…'
                    : saveState === 'dirty'
                    ? 'Unsaved changes'
                    : saveState === 'saved'
                    ? 'Saved & indexed'
                    : ''}
                </span>

                <button
                  type="button"
                  onClick={() => attachFileInputRef.current?.click()}
                  disabled={uploadingFile}
                  title="Attach Image, Word (.docx), PowerPoint (.pptx), Text (.txt), or Markdown (.md) under 15MB"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1A1918] bg-white border border-[#E5E2DC] hover:border-[#1B4332] rounded-md transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Paperclip className="w-3.5 h-3.5 text-[#1B4332]" />
                  <span>{uploadingFile ? 'Attaching…' : 'Attach File (<15MB)'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleManualSave()}
                  disabled={saveState === 'saving' || uploadingFile}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1B4332] bg-[#EEF4F0] hover:bg-[#DCE9E1] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>

                <button
                  type="button"
                  onClick={() => onAskAboutNote(draftTitle || activeNote.title)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#3E3C38] hover:text-[#1B4332] bg-white border border-[#E5E2DC] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>Ask AI</span>
                </button>

                <button
                  type="button"
                  onClick={() => void onTogglePin(activeNote.id, !activeNote.pinned)}
                  title={activeNote.pinned ? 'Unpin note' : 'Pin note'}
                  className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                    activeNote.pinned
                      ? 'bg-[#EEF4F0] border-[#1B4332]/30 text-[#1B4332]'
                      : 'bg-white border-[#E5E2DC] text-[#5E5B56] hover:text-[#1A1918]'
                  }`}
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleExportMarkdown}
                  title="Download Markdown (.md)"
                  className="p-1.5 bg-white border border-[#E5E2DC] text-[#5E5B56] hover:text-[#1A1918] rounded-md transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>

                {confirmDeleteId === activeNote.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        void onDeleteNote(activeNote.id);
                      }}
                      className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md cursor-pointer whitespace-nowrap"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2 py-1.5 text-xs text-[#5E5B56] hover:text-[#1A1918] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(activeNote.id)}
                    title="Delete note"
                    className="p-1.5 bg-white border border-[#E5E2DC] text-[#5E5B56] hover:text-[#B91C1C] rounded-md transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {uploadError && (
              <div className="px-8 py-2.5 bg-[#FEF2F2] border-b border-[#FECACA] text-xs text-[#991B1B] flex items-center justify-between">
                <span>{uploadError}</span>
                <button
                  type="button"
                  onClick={() => setUploadError(null)}
                  className="text-[#991B1B] hover:underline ml-4 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Note Header Metadata (Unboxed Editorial Styling) */}
            <div className="px-8 pt-6 pb-4 border-b border-[#E5E2DC]">
              <input
                type="text"
                value={draftTitle}
                maxLength={LIMITS.MAX_NOTE_TITLE}
                onChange={(e) => {
                  const val = e.target.value;
                  setDraftTitle(val);
                  scheduleAutoSave(
                    activeNote.id,
                    val,
                    draftContent,
                    draftCollection,
                    draftTags,
                    draftAttachments
                  );
                }}
                placeholder="Note title…"
                className="w-full font-editorial text-2xl lg:text-3xl font-semibold text-[#1A1918] placeholder:text-[#A39F97] focus:outline-none bg-transparent mb-3"
              />

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#5E5B56]">
                <label className="inline-flex items-center gap-1.5">
                  <span>Collection:</span>
                  <select
                    value={draftCollection}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftCollection(val);
                      scheduleAutoSave(
                        activeNote.id,
                        draftTitle,
                        draftContent,
                        val,
                        draftTags,
                        draftAttachments
                      );
                    }}
                    className="font-medium text-[#1A1918] bg-[#FAF9F6] border border-[#E5E2DC] rounded px-2 py-0.5 focus:outline-none focus:border-[#1B4332]"
                  >
                    {collections.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>

                <span aria-hidden="true">·</span>

                <span className="font-mono tabular-nums">{liveWordCount} words</span>

                <span aria-hidden="true">·</span>

                <div className="flex flex-wrap items-center gap-2">
                  {draftTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-[#1B4332]"
                    >
                      <span>#{tag}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        aria-label={`Remove tag ${tag}`}
                        className="text-[#8A867E] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {draftTags.length < LIMITS.MAX_TAGS && (
                    <input
                      type="text"
                      value={tagInput}
                      maxLength={LIMITS.MAX_TAG_LEN}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          handleAddTag(tagInput);
                        }
                      }}
                      onBlur={() => {
                        if (tagInput.trim()) handleAddTag(tagInput);
                      }}
                      placeholder="+ add tag"
                      className="w-24 text-xs text-[#1A1918] placeholder:text-[#8A867E] bg-transparent focus:outline-none"
                    />
                  )}
                </div>
              </div>

              {/* Attached Document References Bar */}
              {draftAttachments.length > 0 && (
                <div className="mt-4 pt-3 border-t border-[#E5E2DC]/70">
                  <p className="text-[11px] font-semibold text-[#5E5B56] mb-2">
                    Attached Document References ({draftAttachments.length})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {draftAttachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 bg-[#FAF9F6] border border-[#E5E2DC] rounded-lg text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {att.fileType === 'image' ? (
                            <ImageIcon className="w-3.5 h-3.5 text-[#1B4332] shrink-0" />
                          ) : (
                            <FileText className="w-3.5 h-3.5 text-[#1B4332] shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="font-medium text-[#1A1918] truncate">
                              {att.fileName}
                            </p>
                            <p className="text-[11px] text-[#7A766F] font-mono tabular-nums">
                              {att.fileType.toUpperCase()} · {formatBytes(att.sizeBytes)} ·{' '}
                              {att.source === 'telegram' ? 'Telegram' : 'Web'}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {att.fileType === 'image' && (
                            <button
                              type="button"
                              onClick={() => void handlePreviewImageAttachment(att)}
                              title="Preview image"
                              className="p-1 text-[#5E5B56] hover:text-[#1B4332] rounded cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void downloadAttachmentFile(att)}
                            title="Download original file"
                            className="p-1 text-[#5E5B56] hover:text-[#1B4332] rounded cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveAttachment(att.id)}
                            title="Remove reference from note"
                            className="p-1 text-[#8A867E] hover:text-[#B91C1C] rounded cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Markdown Formatting Strip (Write & Split modes) */}
            {editorMode !== 'preview' && (
              <div className="px-8 py-2 border-b border-[#E5E2DC]/70 flex items-center gap-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => insertMarkdown('## ', '', 'Section Heading')}
                  title="Heading"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <Heading2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('**', '**', 'bold text')}
                  title="Bold"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <Bold className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('*', '*', 'italic text')}
                  title="Italic"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <Italic className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('- ', '', 'List item')}
                  title="Bullet list"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <List className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('- [ ] ', '', 'Action item')}
                  title="Checklist"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <CheckSquare className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('> ', '', 'Key takeaway or quote')}
                  title="Quote"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <Quote className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => insertMarkdown('```\n', '\n```', 'code snippet')}
                  title="Code block"
                  className="p-1.5 text-[#5E5B56] hover:text-[#1A1918] hover:bg-[#F2F0EB] rounded cursor-pointer"
                >
                  <Code className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Editor / Preview Body */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              {(editorMode === 'write' || editorMode === 'split') && (
                <div
                  className={`flex-1 min-w-0 h-full overflow-y-auto ${
                    editorMode === 'split' ? 'border-r border-[#E5E2DC]' : ''
                  }`}
                >
                  <textarea
                    ref={textareaRef}
                    value={draftContent}
                    maxLength={LIMITS.MAX_NOTE_CONTENT}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftContent(val);
                      scheduleAutoSave(
                        activeNote.id,
                        draftTitle,
                        val,
                        draftCollection,
                        draftTags,
                        draftAttachments
                      );
                    }}
                    placeholder="Write in Markdown or click Attach File (<15MB) to extract text from Images, Word (.docx), PowerPoint (.pptx), Text (.txt), or Markdown (.md)…"
                    className="w-full h-full min-h-[420px] px-8 py-6 text-[15px] leading-[1.75] text-[#1A1918] placeholder:text-[#A39F97] font-mono resize-none focus:outline-none bg-white"
                  />
                </div>
              )}

              {(editorMode === 'preview' || editorMode === 'split') && (
                <div className="flex-1 min-w-0 h-full overflow-y-auto px-8 py-6 bg-[#FAF9F6]/40">
                  {draftContent.trim() ? (
                    <div className="kb-prose">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          a: ({ href, children }) =>
                            isSafeHref(href) ? (
                              <a href={href} target="_blank" rel="noopener noreferrer">
                                {children}
                              </a>
                            ) : (
                              <span>{children}</span>
                            ),
                        }}
                      >
                        {draftContent}
                      </ReactMarkdown>
                    </div>
                  ) : (
                    <p className="text-sm text-[#8A867E] italic">
                      Nothing written yet — switch to Write mode or attach a document.
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* Image Preview Modal */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-[#1A1918]/60 flex items-center justify-center p-6"
          onClick={closePreviewImage}
        >
          <div
            className="max-w-3xl w-full bg-white border border-[#E5E2DC] rounded-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-[#E5E2DC] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1A1918] truncate">
                {previewImage.fileName}
              </span>
              <button
                type="button"
                onClick={closePreviewImage}
                className="p-1 text-[#5E5B56] hover:text-[#1A1918] rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-[#FAF9F6] flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={previewImage.url}
                alt={previewImage.fileName}
                className="max-w-full max-h-[68vh] object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
