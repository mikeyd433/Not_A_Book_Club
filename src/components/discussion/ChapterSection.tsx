import { useState } from 'react'
import type { ChapterOption } from '@/lib/books/queries'
import { useAuth } from '@/lib/auth/AuthProvider'
import { countNodes, type TreeNode } from '@/lib/discussion/forest'
import {
  renderChapterThoughtsImage,
  shareOrDownloadImage,
  type ExportableComment,
} from '@/lib/export/chapterThoughts'
import CommentNode from './CommentNode'
import Composer, { type ComposerSubmit } from './Composer'

// A chapter past the reader's current position -- no composer, no
// comments, just the label, so Discussion still shows the book's whole
// shape instead of silently omitting chapters they haven't reached yet.
export function LockedChapterBar({ label }: { label: string }) {
  return (
    <div className="-mx-4 bg-surface-alt px-4 py-2 text-center" data-tour="locked-chapter">
      <h2 className="truncate text-sm text-muted">🔒 {label}</h2>
    </div>
  )
}

export default function ChapterSection({
  chapter,
  roots,
  isRevealed,
  onReveal,
  taggableChapters,
  isAdmin,
  bookId,
  bookTitle,
  myComments,
  onPost,
  onReply,
}: {
  chapter: ChapterOption
  roots: TreeNode[]
  isRevealed: boolean
  onReveal: () => void
  taggableChapters: ChapterOption[]
  isAdmin: boolean
  bookId: string
  bookTitle: string
  myComments: ExportableComment[]
  onPost: (input: ComposerSubmit) => Promise<void>
  onReply: (input: ComposerSubmit, parentId: string) => Promise<void>
}) {
  const { user } = useAuth()
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  // While hidden, posting multiple comments shouldn't require revealing
  // everyone else's just to keep track of your own -- only other people's
  // comments count toward "hidden" and get held back from view.
  const myRoots = roots.filter((r) => r.comment.user_id === user?.id)
  const otherRoots = roots.filter((r) => r.comment.user_id !== user?.id)
  const hiddenCount = countNodes(otherRoots)

  async function handleShare() {
    setExportError('')
    setExporting(true)
    try {
      const blob = await renderChapterThoughtsImage(bookTitle, chapter.label, myComments)
      await shareOrDownloadImage(
        blob,
        `${bookTitle} - ${chapter.label}.png`.replace(/[\\/:*?"<>|]/g, ''),
        `My thoughts on ${chapter.label}`,
      )
    } catch {
      setExportError("Couldn't put that image together -- try again?")
    } finally {
      setExporting(false)
    }
  }

  return (
    <div id={`chapter-${chapter.id}`} className="space-y-2">
      <div className="space-y-2" data-tour="chapter-top">
        <div className="-mx-4 flex items-center justify-between gap-2 bg-surface-alt px-4 py-2">
          <span className="w-9 flex-shrink-0" aria-hidden="true" />
          <h2 className="min-w-0 flex-1 truncate text-center text-sm font-bold uppercase tracking-wide">
            {chapter.label}
          </h2>
          {myComments.length > 0 ? (
            <button
              onClick={handleShare}
              disabled={exporting}
              title="Share your thoughts on this chapter"
              className="min-h-9 w-9 flex-shrink-0 rounded-full text-base disabled:opacity-60"
            >
              {exporting ? '…' : '📤'}
            </button>
          ) : (
            <span className="w-9 flex-shrink-0" aria-hidden="true" />
          )}
        </div>
        {exportError && <p className="text-center text-xs text-red-600">{exportError}</p>}

        <Composer chapters={[chapter]} defaultChapterId={chapter.id} onSubmit={onPost} />
      </div>

      {isRevealed ? (
        roots.length > 0 && (
          <ul>
            {roots.map((node) => (
              <CommentNode
                key={node.comment.id}
                node={node}
                sectionChapterId={chapter.id}
                taggableChapters={taggableChapters}
                isAdmin={isAdmin}
                bookId={bookId}
                onReply={onReply}
              />
            ))}
          </ul>
        )
      ) : (
        <>
          {myRoots.length > 0 && (
            <ul>
              {myRoots.map((node) => (
                <CommentNode
                  key={node.comment.id}
                  node={node}
                  sectionChapterId={chapter.id}
                  taggableChapters={taggableChapters}
                  isAdmin={isAdmin}
                  bookId={bookId}
                  onReply={onReply}
                />
              ))}
            </ul>
          )}
          {hiddenCount > 0 && (
            <div className="rounded-card bg-surface-alt p-3 text-center" data-tour="hidden-reveal">
              <p className="text-xs text-muted">
                🙈 {hiddenCount} comment{hiddenCount === 1 ? '' : 's'} hidden
              </p>
              <button
                onClick={onReveal}
                className="mt-1 min-h-9 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-accent"
              >
                Reveal
              </button>
            </div>
          )}
        </>
      )}

      {roots.length === 0 && <p className="text-xs text-muted">No comments yet.</p>}
    </div>
  )
}
