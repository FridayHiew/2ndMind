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
  const [showMobileThreads, setShowMobileThreads] = useState(false);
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
        '总结我知识库中的核心架构与设计原则',
        '我最近的工作笔记里有哪些待办与关键结论？',
        '对比我收藏的几篇笔记中的重点差异',
      ];
    }
    const prompts: string[] = [];
    if (notes[0]) {
      prompts.push(`总结《${notes[0].title}》的核心要点与行动项`);
    }
    if (notes[1]) {
      prompts.push(`《${notes[1].title}》里提到了哪些关键规则或检查清单？`);
    }
    if (notes.length >= 2) {
      prompts.push('我保存的这些知识笔记之间有哪些共同主题或核心结论？');
    } else if (notes[0]) {
      prompts.push(`列出《${notes[0].title}》中的具体建议与注意事项`);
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

  const renderThreadList = () => (
    <div className="flex-1 overflow-y-auto p-2 space-y-1">
      {chats.length === 0 ? (
        <p className="px-3 py-6 text-xs text-[#8A867E] text-center leading-relaxed">
          你的历史问答对话会自动保存在这里。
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
                  setShowMobileThreads(false);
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
                  {chat.scopeCollection === 'all' ? '全部笔记' : chat.scopeCollection} ·{' '}
                  {chat.messageCount} 条消息
                </p>
              </button>
              <button
                type="button"
                onClick={() => void onDeleteChat(chat.id)}
                aria-label={`删除对话 ${chat.title}`}
                className="opacity-0 group-hover:opacity-100 p-1.5 mr-1 text-[#8A867E] hover:text-[#B91C1C] transition-opacity cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })
      )}
    </div>
  );

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden bg-[#FAF9F6] relative">
      {/* Desktop Thread History Column */}
      <aside className="hidden xl:flex w-64 shrink-0 border-r border-[#E5E2DC] bg-[#FAF9F6] flex-col min-h-0">
        <div className="p-3.5 border-b border-[#E5E2DC] flex items-center justify-between">
          <span className="text-xs font-semibold text-[#5E5B56]">历史问答对话 ({chats.length})</span>
          <button
            type="button"
            onClick={() => {
              onSelectChat(null);
              setInspectedCitation(null);
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#1B4332] hover:text-[#2D6A4F] cursor-pointer whitespace-nowrap"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>新对话</span>
          </button>
        </div>
        {renderThreadList()}
      </aside>

      {/* Mobile / Tablet Thread History Drawer */}
      {showMobileThreads && (
        <div className="fixed inset-0 z-40 xl:hidden flex">
          <div
            className="fixed inset-0 bg-[#1A1918]/30"
            onClick={() => setShowMobileThreads(false)}
          />
          <aside className="relative z-10 w-72 h-full bg-[#FAF9F6] border-r border-[#E5E2DC] flex flex-col">
            <div className="p-3.5 border-b border-[#E5E2DC] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1A1918]">
                历史问答对话 ({chats.length})
              </span>
              <button
                type="button"
                onClick={() => setShowMobileThreads(false)}
                className="p-1 text-[#5E5B56] hover:text-[#1A1918] rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderThreadList()}
          </aside>
        </div>
      )}

      {/* Primary Conversation Canvas */}
      <div className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Retrieval Scope & Grounding Bar */}
        <div className="px-6 py-3 border-b border-[#E5E2DC] bg-[#FAF9F6]/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <label className="inline-flex items-center gap-2 text-xs text-[#5E5B56]">
              <span>检索范围:</span>
              <select
                value={scopeCollection}
                onChange={(e) => setScopeCollection(e.target.value)}
                className="text-xs font-medium text-[#1A1918] bg-white border border-[#E5E2DC] rounded-md px-2.5 py-1 focus:outline-none focus:border-[#1B4332]"
              >
                <option value="all">全部知识笔记 ({notes.length})</option>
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
                严格基于笔记 (防幻觉)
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
                笔记 + AI 通用知识
              </button>
            </div>
          </div>

          <div className="xl:hidden flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowMobileThreads(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#3E3C38] bg-white border border-[#D5D1C8] rounded-md hover:border-[#1B4332] cursor-pointer whitespace-nowrap"
            >
              <span>历史对话 ({chats.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onSelectChat(null);
                setInspectedCitation(null);
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1B4332] hover:text-[#2D6A4F] cursor-pointer whitespace-nowrap"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>新对话</span>
            </button>
          </div>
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
                  向你的私人知识库提问 (Ask KnowledgeBot)
                </h1>
                <p className="text-sm text-[#5E5B56] leading-relaxed max-w-xl mb-8">
                  {notes.length > 0
                    ? `当前可在 ${notes.length} 篇已保存的知识笔记与上传附件中进行混合语义检索（RAG）。每一条回答都会附带可点击的原文引用角标 [1]、[2]。`
                    : '请先添加 Markdown 笔记或上传文档（<15MB），以便 AI 能够基于你的个人知识库进行检索与引用。'}
                </p>

                {notes.length === 0 ? (
                  <button
                    type="button"
                    onClick={onGoToNotes}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>前往创建第一篇笔记</span>
                  </button>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-[#5E5B56]">💡 推荐提问（点击直接提问）：</p>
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
                              引用笔记来源 ({msg.citations.length} 处 · 点击查看原文段落)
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
                                      匹配度 {Math.round(cit.score * 100)}%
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
                      正在检索相关知识切片并生成带引用的回答…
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
                placeholder="输入问题检索你的笔记或上传文档（按 Enter 发送，Shift+Enter 换行）…"
                className="flex-1 px-2.5 py-1.5 text-sm text-[#1A1918] placeholder:text-[#8A867E] bg-transparent resize-none focus:outline-none max-h-36"
              />
              <button
                type="submit"
                disabled={sending || !question.trim()}
                aria-label="发送提问"
                className="p-2.5 bg-[#1B4332] hover:bg-[#2D6A4F] disabled:opacity-40 text-white rounded-lg transition-colors shrink-0 cursor-pointer"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-2 text-[11px] text-[#7A766F] flex items-center justify-between">
              <span>Enter 发送提问 · Shift+Enter 换行</span>
              <span>混合向量 + 关键词 RAG 检索 · 点击 [1] 角标可查看原文</span>
            </p>
          </form>
        </div>
      </div>

      {/* Contextual Citation Source Drawer */}
      {inspectedCitation && (
        <aside className="w-80 lg:w-[340px] shrink-0 border-l border-[#E5E2DC] bg-[#F2F0EB] flex flex-col min-h-0">
          <div className="px-5 py-4 border-b border-[#E5E2DC] flex items-center justify-between">
            <span className="text-xs font-semibold text-[#1B4332] font-mono">
              引用来源 [{inspectedCitation.index}]
            </span>
            <button
              type="button"
              onClick={() => setInspectedCitation(null)}
              aria-label="关闭引用详情"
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
                分类：{inspectedCitation.collection} · 相关度 {Math.round(inspectedCitation.score * 100)}%
              </p>
            </div>

            {inspectedCitation.attachments && inspectedCitation.attachments.length > 0 && (
              <div className="p-3.5 bg-white border border-[#E5E2DC] rounded-lg space-y-2">
                <p className="text-xs font-semibold text-[#5E5B56]">
                  关联原始附件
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
                      <span>下载</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="p-4 bg-white border border-[#E5E2DC] rounded-lg">
              <p className="text-xs font-semibold text-[#5E5B56] mb-2">命中的原文片段</p>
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
              <span>在笔记编辑器中打开全文</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
