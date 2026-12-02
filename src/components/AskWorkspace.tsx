import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp,
  BookOpen,
  Download,
  ExternalLink,
  MessageSquarePlus,
  Paperclip,
  Trash2,
  X,
} from 'lucide-react';
import { downloadAttachmentFile } from '../services/api';
import type { ChatMessage, ChatThread, CitationSource, Note } from '../types';

interface AskWorkspaceProps {
  notes: Note[];
  collections: string[];
  chats: ChatThread[];
  activeChatId: string | null;
  messages: ChatMessage[];
  loadingMessages: boolean;
  sending: boolean;
  error: string | null;
  prefilledQuestion: string | null;
  onConsumePrefilled: () => void;
  onSelectChat: (chatId: string | null) => void;
  onDeleteChat: (chatId: string) => Promise<void>;
  onAskQuestion: (params: {
    question: string;
    scopeCollection: string;
    strictGrounding: boolean;
  }) => Promise<void>;
  onOpenNote: (noteId: string) => void;
  onGoToNotes: () => void;
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const t = href.trim().toLowerCase();
  return (
    t.startsWith('https://') ||
    t.startsWith('http://') ||
    t.startsWith('mailto:') ||
    t.startsWith('#')
  );
}

function renderWithCitations(
  node: React.ReactNode,
  citations: CitationSource[],
  onSelectCitation: (citation: CitationSource) => void
): React.ReactNode {
  if (typeof node === 'string') {
    const parts = node.split(/(\[\d+\])/g);
    if (parts.length === 1) return node;
    return parts.map((part, idx) => {
      const m = /^\[(\d+)\]$/.exec(part);
      if (!m) return <React.Fragment key={idx}>{part}</React.Fragment>;
      const num = Number.parseInt(m[1], 10);
      const found = citations.find((c) => c.index === num);
      if (!found) return <React.Fragment key={idx}>{part}</React.Fragment>;
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onSelectCitation(found)}
          title={`Source [${found.index}]: ${found.noteTitle}`}
          className="inline-flex items-center justify-center mx-0.5 px-1.5 py-0 text-[11px] font-mono font-medium text-[#1B4332] bg-[#EEF4F0] hover:bg-[#1B4332] hover:text-white rounded transition-colors align-baseline cursor-pointer"
        >
          {found.index}
        </button>
      );
    });
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => (
      <React.Fragment key={i}>
        {renderWithCitations(child, citations, onSelectCitation)}
      </React.Fragment>
    ));
  }
  return node;
}

export function AskWorkspace({
  notes,
  collections,
  chats,
  activeChatId,
  messages,
  loadingMessages,
  sending,
  error,
  prefilledQuestion,
  onConsumePrefilled,
  onSelectChat,
  onDeleteChat,
  onAskQuestion,
  onOpenNote,
  onGoToNotes,
}: AskWorkspaceProps) {
  const [question, setQuestion] = useState('');
  const [scopeCollection, setScopeCollection] = useState('all');
  const [strictGrounding, setStrictGrounding] = useState(true);
  const [inspectedCitation, setInspectedCitation] = useState<CitationSource | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || null,
    [chats, activeChatId]
  );

  useEffect(() => {
    if (activeChat) {
      setScopeCollection(activeChat.scopeCollection || 'all');
      setStrictGrounding(activeChat.strictGrounding);
    }
  }, [activeChat]);

  useEffect(() => {
    if (prefilledQuestion) {
      setQuestion(prefilledQuestion);
      onConsumePrefilled();
    }
  }, [prefilledQuestion, onConsumePrefilled]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const suggestedPrompts = useMemo(() => {
    if (notes.length === 0) {
      return [
        'Summarize my key architectural principles',
        'What are the action items in my recent work notes?',
        'Compare my reading notes on note-taking systems',
      ];
    }
    const prompts: string[] = [];
    if (notes[0]) {
      prompts.push(`Summarize the key points from "${notes[0].title}"`);
    }
    if (notes[1]) {
      prompts.push(`What checklists or guardrails are mentioned in "${notes[1].title}"?`);
    }
    if (notes.length >= 2) {
      prompts.push('What themes or principles connect my saved notes?');
    } else if (notes[0]) {
      prompts.push(`List any concrete recommendations inside "${notes[0].title}"`);
    }
    return prompts.slice(0, 3);
  }, [notes]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || sending) return;
    setQuestion('');
    await onAskQuestion({
      question: trimmed,
      scopeCollection,
      strictGrounding,
    });
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden bg-[#FAF9F6]">
      {/* Thread History Column */}
      <aside className="hidden xl:flex w-60 shrink-0 border-r border-[#E5E2DC] bg-[#FAF9F6] flex-col min-h-0">
        <div className="p-3.5 border-b border-[#E5E2DC] flex items-center justify-between">
          <span className="text-xs font-semibold text-[#5E5B56]">Threads</span>
          <button
            type="button"
            onClick={() => {
              onSelectChat(null);
              setInspectedCitation(null);
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#1B4332] hover:text-[#2D6A4F] cursor-pointer whitespace-nowrap"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {chats.length === 0 ? (
            <p className="px-3 py-6 text-xs text-[#8A867E] text-center leading-relaxed">
              Your Q&amp;A threads will be saved here automatically.
            </p>
          ) : (
            chats.map((chat) => {
              const isSelected = chat.id === activeChatId;
              return (
                <div
                  key={chat.id}
                  className={`group flex items-center justify-between rounded-lg transition-colors ${
                    isSelected
                      ? 'bg-white border border-[#E5E2DC] text-[#1B4332]'
                      : 'border border-transparent text-[#3E3C38] hover:bg-[#F2F0EB]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectChat(chat.id);
                      setInspectedCitation(null);
                    }}
                    className="flex-1 min-w-0 text-left px-3 py-2 cursor-pointer"
                  >
                    <p
                      className={`text-xs truncate ${
                        isSelected ? 'font-semibold' : 'font-medium'
                      }`}
                    >
                      {chat.title}
                    </p>
                    <p className="text-[11px] text-[#7A766F] font-mono tabular-nums mt-0.5">
                      {chat.scopeCollection === 'all' ? 'All notes' : chat.scopeCollection} ·{' '}
                      {chat.messageCount} msgs
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteChat(chat.id)}
                    aria-label={`Delete thread ${chat.title}`}
                    className="opacity-0 group-hover:opacity-100 p-1.5 mr-1 text-[#8A867E] hover:text-[#B91C1C] transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Primary Conversation Canvas */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Retrieval Scope & Grounding Bar */}
        <div className="px-6 py-3 border-b border-[#E5E2DC] bg-[#FAF9F6]/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <label className="inline-flex items-center gap-2 text-xs text-[#5E5B56]">
              <span>Scope:</span>
              <select
                value={scopeCollection}
                onChange={(e) => setScopeCollection(e.target.value)}
                className="text-xs font-medium text-[#1A1918] bg-white border border-[#E5E2DC] rounded-md px-2.5 py-1 focus:outline-none focus:border-[#1B4332]"
              >
                <option value="all">All Notes ({notes.length})</option>
                {collections.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center gap-1 p-0.5 bg-[#F2F0EB] rounded-lg">
              <button
                type="button"
                onClick={() => setStrictGrounding(true)}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  strictGrounding
                    ? 'bg-white text-[#1B4332] font-semibold'
                    : 'text-[#5E5B56] hover:text-[#1A1918]'
                }`}
              >
                Notes only
              </button>
              <button
                type="button"
                onClick={() => setStrictGrounding(false)}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  !strictGrounding
                    ? 'bg-white text-[#1B4332] font-semibold'
                    : 'text-[#5E5B56] hover:text-[#1A1918]'
                }`}
              >
                Notes + general
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              onSelectChat(null);
              setInspectedCitation(null);
            }}
            className="xl:hidden inline-flex items-center gap-1.5 text-xs font-medium text-[#1B4332] hover:text-[#2D6A4F] cursor-pointer whitespace-nowrap"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>New Thread</span>
          </button>
        </div>

        {/* Message Stream */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 lg:px-10 py-8">
          <div className="max-w-3xl mx-auto">
            {loadingMessages ? (
              <div className="space-y-6 animate-pulse">
                <div className="h-12 bg-[#F2F0EB] rounded-lg w-2/3 ml-auto" />
                <div className="h-28 bg-[#FAF9F6] rounded-lg w-full" />
              </div>
            ) : messages.length === 0 ? (
              <div className="py-10">
                <h1 className="font-editorial text-3xl font-semibold text-[#1A1918] mb-3">
                  Ask your knowledge base
                </h1>
                <p className="text-sm text-[#5E5B56] leading-relaxed max-w-xl mb-8">
                  {notes.length > 0
                    ? `Search across ${notes.length} saved ${
                        notes.length === 1 ? 'note' : 'notes'
                      } and uploaded documents using natural language. Every claim backed by your library includes clickable inline citations.`
                    : 'Add markdown notes or upload documents (<15MB) first so KnowledgeBot has personal context to cite.'}
                </p>

                {notes.length === 0 ? (
                  <button
                    type="button"
                    onClick={onGoToNotes}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Open Notes Library</span>
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-[#5E5B56]">Suggested questions</p>
                    <div className="grid grid-cols-1 gap-2">
                      {suggestedPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() =>
                            void onAskQuestion({
                              question: prompt,
                              scopeCollection,
                              strictGrounding,
                            })
                          }
                          disabled={sending}
                          className="text-left px-4 py-3 text-sm text-[#1A1918] bg-[#FAF9F6] hover:bg-[#F2F0EB] border border-[#E5E2DC] rounded-lg transition-colors cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-8">
                {messages.map((msg) => (
                  <article key={msg.id} className="space-y-3">
                    {msg.role === 'user' ? (
                      <div className="flex justify-end">
                        <div className="max-w-[82%] bg-[#F2F0EB] border border-[#E5E2DC] text-[#1A1918] rounded-xl px-4 py-3 text-sm leading-relaxed">
                          {msg.content}
                        </div>
                      </div>
                    ) : (
                      <div className="pb-6 border-b border-[#E5E2DC]/80">
                        <div className="text-xs font-semibold text-[#1B4332] mb-2">
                          KnowledgeBot
                        </div>
                        <div className="kb-prose">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={{
                              p: ({ children }) => (
                                <p>
                                  {renderWithCitations(
                                    children,
                                    msg.citations,
                                    setInspectedCitation
                                  )}
                                </p>
                              ),
                              li: ({ children }) => (
                                <li>
                                  {renderWithCitations(
                                    children,
                                    msg.citations,
                                    setInspectedCitation
                                  )}
                                </li>
                              ),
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
                            {msg.content}
                          </ReactMarkdown>
                        </div>

                        {msg.citations.length > 0 && (
                          <div className="mt-5 pt-4 border-t border-[#E5E2DC]/70">
                            <p className="text-xs font-semibold text-[#5E5B56] mb-2">
                              Cited Sources ({msg.citations.length})
                            </p>
                            <div className="space-y-1.5">
                              {msg.citations.map((cit) => {
                                const attachCount = cit.attachments?.length || 0;
                                return (
                                  <button
                                    key={`${msg.id}-${cit.index}-${cit.noteId}`}
                                    type="button"
                                    onClick={() => setInspectedCitation(cit)}
                                    className={`w-full text-left flex items-center justify-between gap-3 px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                                      inspectedCitation?.noteId === cit.noteId &&
                                      inspectedCitation?.index === cit.index
                                        ? 'bg-[#EEF4F0] border-[#1B4332]/40'
                                        : 'bg-[#FAF9F6] border-[#E5E2DC] hover:border-[#C8C3B8]'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <span className="font-mono text-xs font-semibold text-[#1B4332] shrink-0">
                                        [{cit.index}]
                                      </span>
                                      <span className="text-xs font-medium text-[#1A1918] truncate">
                                        {cit.noteTitle}
                                      </span>
                                      <span className="text-[11px] text-[#7A766F] shrink-0 hidden sm:inline">
                                        · {cit.collection}
                                      </span>
                                      {attachCount > 0 && (
                                        <span className="inline-flex items-center gap-1 text-[11px] text-[#1B4332] shrink-0">
                                          <Paperclip className="w-3 h-3" />
                                          <span className="truncate max-w-[140px]">
                                            {cit.attachments![0].fileName}
                                          </span>
                                        </span>
                                      )}
                                    </div>
                                    <span className="font-mono text-[11px] tabular-nums text-[#5E5B56] shrink-0">
                                      {Math.round(cit.score * 100)}% match
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                ))}

                {sending && (
                  <div className="space-y-2.5 py-2">
                    <div className="text-xs font-semibold text-[#1B4332]">KnowledgeBot</div>
                    <p className="text-sm text-[#5E5B56]">
                      Searching indexed passages and synthesizing cited answer…
                    </p>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-6 px-4 py-3 text-sm text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg"
              >
                {error}
              </div>
            )}
          </div>
        </div>

        {/* Question Composer */}
        <div className="px-6 lg:px-10 py-4 border-t border-[#E5E2DC] bg-[#FAF9F6]/70">
          <form onSubmit={handleSubmit} className="max-w-3xl mx-auto">
            <div className="flex items-end gap-2 bg-white border border-[#D5D1C8] focus-within:border-[#1B4332] rounded-xl p-2 transition-colors">
              <textarea
                rows={1}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit(e);
                  }
                }}
                placeholder="Ask a question about your notes or uploaded documents…"
                className="flex-1 px-2.5 py-1.5 text-sm text-[#1A1918] placeholder:text-[#8A867E] bg-transparent resize-none focus:outline-none max-h-36"
              />
              <button
                type="submit"
                disabled={sending || !question.trim()}
                aria-label="Send question"
                className="p-2.5 bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-40 text-white rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-2 text-[11px] text-[#7A766F] flex items-center justify-between">
              <span>Press Enter to ask · Shift+Enter for newline</span>
              <span>Hybrid Semantic + Keyword RAG · Clickable Citations</span>
            </p>
          </form>
        </div>
      </div>

      {/* Contextual Citation Source Drawer */}
      {inspectedCitation && (
        <aside className="w-80 lg:w-[340px] shrink-0 border-l border-[#E5E2DC] bg-[#F2F0EB] flex flex-col min-h-0">
          <div className="px-5 py-4 border-b border-[#E5E2DC] flex items-center justify-between">
            <span className="text-xs font-semibold text-[#1B4332] font-mono">
              Source [{inspectedCitation.index}]
            </span>
            <button
              type="button"
              onClick={() => setInspectedCitation(null)}
              aria-label="Close source drawer"
              className="p-1 text-[#5E5B56] hover:text-[#1A1918] rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div>
              <h3 className="font-editorial text-lg font-semibold text-[#1A1918] leading-snug mb-1.5">
                {inspectedCitation.noteTitle}
              </h3>
              <p className="text-xs text-[#5E5B56] font-mono tabular-nums">
                {inspectedCitation.collection} · {Math.round(inspectedCitation.score * 100)}%
                relevance
              </p>
            </div>

            {inspectedCitation.attachments && inspectedCitation.attachments.length > 0 && (
              <div className="p-3.5 bg-white border border-[#E5E2DC] rounded-lg space-y-2">
                <p className="text-xs font-semibold text-[#5E5B56]">
                  Attached Document Reference
                </p>
                {inspectedCitation.attachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center justify-between gap-2 text-xs pt-1"
                  >
                    <span className="font-medium text-[#1A1918] truncate">
                      {att.fileName} ({att.fileType.toUpperCase()})
                    </span>
                    <button
                      type="button"
                      onClick={() => void downloadAttachmentFile(att)}
                      className="inline-flex items-center gap-1 text-[#1B4332] hover:underline shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="p-4 bg-white border border-[#E5E2DC] rounded-lg">
              <p className="text-xs font-semibold text-[#5E5B56] mb-2">Matched Passage</p>
              <p className="text-sm text-[#1A1918] leading-relaxed whitespace-pre-wrap">
                {inspectedCitation.excerpt}
              </p>
            </div>
          </div>

          <div className="p-4 border-t border-[#E5E2DC]">
            <button
              type="button"
              onClick={() => onOpenNote(inspectedCitation.noteId)}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors cursor-pointer"
            >
              <span>Open Full Note in Editor</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
