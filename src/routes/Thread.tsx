import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  useAddChapterAndAdvance,
  useBook,
  useChapters,
  useFullAccess,
  useMyShelfEntry,
  useTaggableChapters,
  useUpsertShelfEntry,
} from '@/lib/books/queries'
import { celebrate } from '@/lib/celebrate'
import { confirmAdvance } from '@/lib/books/confirmAdvance'
import { useComments, useLockedCommentCount, usePostComment } from '@/lib/comments/queries'
import { buildForest, type Comment, type TreeNode } from '@/lib/discussion/forest'
import { useAuth } from '@/lib/auth/AuthProvider'
import ChapterSection, { LockedChapterBar } from '@/components/discussion/ChapterSection'
import ChapterWheelPicker from '@/components/ChapterWheelPicker'
import CoverThumb from '@/components/CoverThumb'
import QueryError from '@/components/QueryError'
import type { MyGroup } from '@/lib/group/useMyGroup'
import { CONDENSED_BAR_SHOW_AFTER, useScrolledPast } from '@/lib/useScrolledPast'
import type { ExportableComment } from '@/lib/export/chapterThoughts'

// Flush with the very top of the viewport (just clearing the
// notch/status-bar inset) rather than leaving room for Layout's global
// header above it -- that header is itself position: sticky, which isn't
// actually staying put in the WebView this installed PWA runs in (same
// reason this bar switched away from sticky), so reserving space for it
// here just left a gap with scrolled-past content showing through.
const CONDENSED_BAR_TOP = 'env(safe-area-inset-top)'

type ChapterOrder = 'asc' | 'desc'
const CHAPTER_ORDER_KEY = 'nabc-chapter-order'

export default function Thread({ group }: { group: MyGroup }) {
  const { bookId } = useParams<{ bookId: string }>()
  const { user } = useAuth()
  const { data: book } = useBook(bookId!)
  const { data: chapters } = useChapters(bookId!)
  const { data: myEntry } = useMyShelfEntry(bookId!)
  const {
    data: comments,
    isError: commentsError,
    error: commentsErrorDetail,
    refetch: refetchComments,
  } = useComments(bookId!)
  const { data: lockedCount } = useLockedCommentCount(bookId!)
  const upsertShelf = useUpsertShelfEntry(bookId!)
  const postComment = usePostComment(bookId!)
  const taggableChapters = useTaggableChapters(bookId!)
  const addNextChapter = useAddChapterAndAdvance(bookId!)
  const fullAccess = useFullAccess(bookId!)

  const isAdmin = group.role === 'admin'
  const [addChapterError, setAddChapterError] = useState('')
  const [showChapterPicker, setShowChapterPicker] = useState(false)
  // Bumped on a cancelled advance to force the wheel picker to remount and
  // re-settle on the still-current chapter -- see BookDetail's picker for
  // why this is needed.
  const [pickerResetKey, setPickerResetKey] = useState(0)
  // Two separate DOM spots can hold the picker (the condensed bar's pill
  // once scrolled past the header, or the full-size button at the top),
  // but never both at once -- a click outside whichever one is actually
  // mounted closes it.
  const condensedPickerRef = useRef<HTMLDivElement>(null)
  const topPickerButtonRef = useRef<HTMLButtonElement>(null)
  const topPickerDropdownRef = useRef<HTMLDivElement>(null)
  const showCondensedBar = useScrolledPast(CONDENSED_BAR_SHOW_AFTER)
  // Per-device, not synced to the account -- this is just "which end do I
  // want to scroll from today," not a collaborative setting like the
  // per-chapter reveal state, so it doesn't need a shelf_entries round trip.
  const [chapterOrder, setChapterOrder] = useState<ChapterOrder>(() => {
    if (typeof window === 'undefined') return 'asc'
    return window.localStorage.getItem(CHAPTER_ORDER_KEY) === 'desc' ? 'desc' : 'asc'
  })

  // Marks this book's comment activity as seen once the reader actually
  // reaches the discussion (not the "read chapter 1 to start" gate above
  // it) -- Home's unlocked-comment badge reads this back to only count
  // what's happened since. The ref guards against re-firing on every
  // render once myEntry settles; it's reset per book so switching between
  // books in the same session still marks each one independently.
  const markedSeenForBookRef = useRef<string | null>(null)
  useEffect(() => {
    if (!myEntry?.id || (!myEntry.current_chapter_id && !fullAccess)) return
    if (markedSeenForBookRef.current === bookId) return
    markedSeenForBookRef.current = bookId ?? null
    upsertShelf.mutate({ comments_seen_at: new Date().toISOString() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, myEntry?.id, myEntry?.current_chapter_id, fullAccess])

  useEffect(() => {
    if (!showChapterPicker) return
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (condensedPickerRef.current?.contains(target)) return
      if (topPickerButtonRef.current?.contains(target)) return
      if (topPickerDropdownRef.current?.contains(target)) return
      setShowChapterPicker(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showChapterPicker])

  // So catching up on a long book doesn't mean scrolling past every
  // earlier chapter's discussion just to reach the one you're actually
  // on -- ChapterSection gives each chapter section a matching DOM id to
  // land on. 'center' rather than 'start': the fixed condensed bar (once
  // scrolled past the header) would otherwise overlap a chapter landed
  // flush at the very top of the viewport.
  function jumpToCurrentChapter() {
    if (!myEntry?.current_chapter_id) return
    document
      .getElementById(`chapter-${myEntry.current_chapter_id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  function toggleChapterOrder() {
    setChapterOrder((prev) => {
      const next: ChapterOrder = prev === 'asc' ? 'desc' : 'asc'
      window.localStorage.setItem(CHAPTER_ORDER_KEY, next)
      return next
    })
  }

  async function handleAddFirstChapter() {
    const defaultLabel = `Chapter ${addNextChapter.nextChapterNumber}`
    const input = window.prompt(
      'Name this chapter (leave blank to just number it):',
      defaultLabel,
    )
    if (input === null) return
    setAddChapterError('')
    try {
      await addNextChapter.addAndAdvance(input.trim() || defaultLabel)
      celebrate()
    } catch (err) {
      setAddChapterError(
        err instanceof Error ? err.message : 'Failed to add the chapter.',
      )
    }
  }

  // Replies can be tagged to a later chapter than the comment they're
  // replying to (see CommentNode's replyChapters), so the tree is built
  // once across every comment regardless of chapter -- parent/child links
  // stay correct -- and only root comments get partitioned by chapter
  // afterward, for display as separate sections.
  const allRoots = useMemo(
    () => buildForest((comments ?? []) as Comment[]),
    [comments],
  )
  const rootsByChapter = useMemo(() => {
    const map = new Map<string, TreeNode[]>()
    for (const node of allRoots) {
      const list = map.get(node.comment.chapter_id)
      if (list) {
        list.push(node)
      } else {
        map.set(node.comment.chapter_id, [node])
      }
    }
    return map
  }, [allRoots])

  // For the "share my thoughts" export -- every comment the viewer
  // personally wrote, grouped by its own chapter_id. Built straight off the
  // flat comments list rather than the tree: a reply can be tagged to a
  // later chapter than the root it nests under (see CommentNode's
  // replyChapters), so it only shows up as a *child* of whichever root's
  // subtree it landed in -- which might belong to a different chapter's
  // section entirely. Grouping by the comment's own chapter_id here finds
  // everything the viewer wrote tagged to a given chapter regardless of
  // where it's nested for display.
  const commentById = useMemo(() => {
    const map = new Map<string, Comment>()
    for (const c of (comments ?? []) as Comment[]) map.set(c.id, c)
    return map
  }, [comments])
  const myCommentsByChapter = useMemo(() => {
    const map = new Map<string, ExportableComment[]>()
    if (!user) return map
    for (const c of (comments ?? []) as Comment[]) {
      if (c.user_id !== user.id) continue
      const parent = c.parent_id ? commentById.get(c.parent_id) : null
      const list = map.get(c.chapter_id) ?? []
      list.push({
        id: c.id,
        body: c.body,
        created_at: c.created_at,
        is_prediction: c.is_prediction,
        spoiler_blocks: c.spoiler_blocks,
        comment_attachments: c.comment_attachments,
        replyToName: parent ? (parent.profiles?.display_name ?? 'someone') : null,
      })
      map.set(c.chapter_id, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.created_at.localeCompare(b.created_at))
    }
    return map
  }, [comments, user, commentById])

  // Every chapter gets stacked here, not just taggable ones -- chapters
  // past the reader's current position render as a locked bar (below)
  // instead of being silently omitted, so Discussion still shows the whole
  // book's shape. The reply/retag chapter dropdowns (passed to
  // ChapterSection as taggableChapters) always stay in natural reading
  // order regardless of this -- only the order sections are stacked in
  // changes.
  const orderedChapters = useMemo(() => {
    const list = chapters ?? []
    return chapterOrder === 'asc' ? list : [...list].reverse()
  }, [chapters, chapterOrder])
  const taggableIds = useMemo(
    () => new Set(taggableChapters.map((c) => c.id)),
    [taggableChapters],
  )

  const revealedChapterIds = myEntry?.revealed_chapter_ids ?? []

  function revealChapter(chapterId: string) {
    if (revealedChapterIds.includes(chapterId)) return
    upsertShelf.mutate({
      revealed_chapter_ids: [...revealedChapterIds, chapterId],
    })
  }

  if (myEntry === undefined || chapters === undefined) {
    return <p className="text-sm text-muted">Loading…</p>
  }

  if (chapters.length === 0) {
    const canAddChapters =
      myEntry?.status === 'reading' ||
      myEntry?.status === 'paused' ||
      myEntry?.status === 'read_before_joining'
    return (
      <div className="rounded-card bg-surface p-4 text-center">
        <p className="text-sm text-muted">
          This book doesn't have any chapters yet.
        </p>
        {canAddChapters ? (
          <button
            onClick={handleAddFirstChapter}
            disabled={addNextChapter.isPending}
            className="mt-3 min-h-11 rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-accent-contrast disabled:opacity-60"
          >
            {addNextChapter.isPending ? 'Adding…' : '+ Add chapter 1'}
          </button>
        ) : (
          <p className="mt-2 text-xs text-muted">
            Set your shelf status to "Reading now" from Overview to add the
            first one.
          </p>
        )}
        {addChapterError && (
          <p className="mt-2 text-xs text-red-600">{addChapterError}</p>
        )}
      </div>
    )
  }

  // Landing on Discussion is now the default entry point from Home, before
  // anyone has necessarily visited Overview to set a reading position --
  // but is_chapter_unlocked has nothing to compare against without one, so
  // with no position set literally nothing unlocks, not even chapter 1.
  // Gate behind one explicit tap instead of silently marking the first
  // chapter read on their behalf -- only shown this once, since it
  // disappears for good the moment a real position is set (here or via
  // Overview's chapter picker).
  // Full access (finished, or read before joining) has nothing to "catch
  // up" on -- useTaggableChapters already unlocks every chapter for them
  // regardless of current_chapter_id, so this gate must skip for them too,
  // or they'd be stuck being told to "read Chapter 1" on a book they've
  // already finished.
  if (!myEntry || (!myEntry.current_chapter_id && !fullAccess)) {
    return (
      <div className="rounded-card bg-surface p-4 text-center">
        <p className="text-sm text-muted">
          Start {chapters[0].label} to join the discussion.
        </p>
        <button
          onClick={() => upsertShelf.mutate({ current_chapter_id: chapters[0].id })}
          disabled={upsertShelf.isPending}
          className="mt-3 min-h-11 rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-accent-contrast disabled:opacity-60"
        >
          ✅ I started {chapters[0].label}
        </button>
      </div>
    )
  }

  if (commentsError) {
    return <QueryError error={commentsErrorDetail} onRetry={() => refetchComments()} />
  }

  const currentChapter = chapters.find((c) => c.id === myEntry.current_chapter_id)

  function handleChapterPicked(chapterId: string) {
    const newChapter = chapters?.find((c) => c.id === chapterId)
    if (!newChapter) return
    const oldPosition = currentChapter?.position
    if (!confirmAdvance(chapters ?? [], oldPosition, newChapter)) {
      setPickerResetKey((k) => k + 1)
      return
    }
    if (oldPosition === undefined || newChapter.position > oldPosition) {
      celebrate()
    }
    upsertShelf.mutate({ current_chapter_id: chapterId })
    setShowChapterPicker(false)
  }

  return (
    <div className="space-y-4">
      {/* Only exists in the DOM once scrolled past BookLayout's own
          cover/title/tabs header -- not shown at the very top, where that
          header is already doing the same job. position: fixed rather than
          sticky: sticky turned out not to reliably stay put in the WebView
          this installed PWA actually runs in. */}
      {showCondensedBar && (
        <div
          ref={condensedPickerRef}
          className="fixed inset-x-0 z-20 bg-surface"
          style={{ top: CONDENSED_BAR_TOP }}
        >
          <div className="border-b border-border px-4 py-2">
            <div className="flex items-center gap-3">
              <CoverThumb
                book={book ?? { title: '', open_library_cover_url: null, default_cover: null }}
                personalCoverPath={myEntry.personal_cover?.storage_path}
                className="w-14 flex-shrink-0 rounded"
              />
              {/* Picker offset below the title rather than squeezed onto
                  the same line -- sharing a row forced the title to
                  truncate to make room for it. Stacked here instead, the
                  picker only takes the width its own label needs (no
                  separate full-width row left empty beside it either). */}
              <div className="min-w-0 flex-1">
                <p className="break-words text-base font-bold">{book?.title}</p>
                <div className="mt-1 flex items-center gap-1.5">
                  <button
                    onClick={() => setShowChapterPicker((s) => !s)}
                    className="flex max-w-full items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs font-semibold text-accent"
                  >
                    <span className="min-w-0 truncate">{currentChapter?.label ?? 'Set chapter'}</span>
                    <span className="flex-shrink-0">▾</span>
                  </button>
                  {chapters.length > 1 && currentChapter && (
                    <button
                      onClick={jumpToCurrentChapter}
                      title="Jump to your current chapter"
                      className="flex-shrink-0 rounded-full border border-border px-2 py-1 text-xs"
                    >
                      📍
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {showChapterPicker && (
            <div className="border-b border-border bg-surface p-2">
              <ChapterWheelPicker
                key={pickerResetKey}
                items={chapters.map((c) => ({ id: c.id, label: c.label }))}
                value={myEntry.current_chapter_id}
                onChange={handleChapterPicked}
              />
            </div>
          )}
        </div>
      )}

      <div className="space-y-5">
        {(!showCondensedBar || chapters.length > 1) && (
          <div className="flex items-center justify-between gap-2">
            {/* At the top of the page, this is the chapter picker -- a
                bigger, easier target than the condensed bar's small pill
                version below, which takes over once scrolled past the
                header (same showChapterPicker state, so a picker left open
                while scrolling just relocates rather than closing). */}
            {!showCondensedBar && (
              <button
                ref={topPickerButtonRef}
                onClick={() => setShowChapterPicker((s) => !s)}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-card bg-surface px-3 py-2 text-left"
              >
                <span className="flex-shrink-0 text-sm font-semibold">Current chapter</span>
                <span className="min-w-0 truncate text-sm text-accent">
                  {currentChapter?.label ?? 'Set chapter'} ▾
                </span>
              </button>
            )}
            <div className="flex flex-shrink-0 items-center gap-2">
              {chapters.length > 1 && currentChapter && (
                <button
                  onClick={jumpToCurrentChapter}
                  title="Jump to your current chapter"
                  className="min-h-9 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-muted active:bg-surface-alt"
                >
                  📍 Jump to current
                </button>
              )}
              {chapters.length > 1 && (
                <button
                  onClick={toggleChapterOrder}
                  className="min-h-9 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-muted active:bg-surface-alt"
                >
                  {chapterOrder === 'asc' ? '↓ Oldest first' : '↑ Newest first'}
                </button>
              )}
            </div>
          </div>
        )}
        {!showCondensedBar && showChapterPicker && (
          <div ref={topPickerDropdownRef} className="rounded-card bg-surface p-2">
            <ChapterWheelPicker
              key={pickerResetKey}
              items={chapters.map((c) => ({ id: c.id, label: c.label }))}
              value={myEntry.current_chapter_id}
              onChange={handleChapterPicked}
            />
          </div>
        )}
        {orderedChapters.map((chapter) =>
          taggableIds.has(chapter.id) ? (
            <ChapterSection
              key={chapter.id}
              chapter={chapter}
              roots={rootsByChapter.get(chapter.id) ?? []}
              isRevealed={revealedChapterIds.includes(chapter.id)}
              onReveal={() => revealChapter(chapter.id)}
              taggableChapters={taggableChapters}
              isAdmin={isAdmin}
              bookId={bookId!}
              bookTitle={book?.title ?? ''}
              myComments={myCommentsByChapter.get(chapter.id) ?? []}
              onPost={async (input) => {
                await postComment.mutateAsync({
                  ...input,
                  madeDuringReread: myEntry!.is_rereading,
                })
              }}
              onReply={async (input, parentId) => {
                await postComment.mutateAsync({
                  ...input,
                  parentId,
                  madeDuringReread: myEntry!.is_rereading,
                })
              }}
            />
          ) : (
            <LockedChapterBar key={chapter.id} label={chapter.label} />
          ),
        )}

        {Boolean(lockedCount) && (
          <p className="rounded-lg bg-surface-alt p-3 text-center text-xs text-muted">
            🔒 {lockedCount} comment{lockedCount === 1 ? '' : 's'} ahead — keep
            reading to unlock
          </p>
        )}
      </div>
    </div>
  )
}
