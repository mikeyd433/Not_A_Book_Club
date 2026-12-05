// Renders a shareable PNG "card" of everything the viewer personally wrote
// on one chapter -- the point is to let someone quickly hand their own
// thoughts to a friend who isn't in the group (texting a screenshot is the
// obvious alternative, but it also grabs the composer, nav chrome, and
// whatever else happened to be on screen). Deliberately independent of any
// one book's accent color -- a fixed, legible palette so this always reads
// well regardless of which book it's exported from.
import { loadImage } from '@/lib/image'
import { supabase } from '@/lib/supabase'

export type ExportableComment = {
  id: string
  body: string
  created_at: string
  is_prediction: boolean
  spoiler_blocks: { ordinal: number; content: string }[]
  comment_attachments: { storage_path: string | null; gif_url: string | null }[]
  // Display name of whoever they were replying to, or null for a root
  // comment -- looked up by the caller (Thread already holds every comment
  // on the book, so it can resolve parent_id without another query).
  replyToName: string | null
}

const CARD_WIDTH = 720
const PADDING = 28
const DPR = 2

const BG_COLOR = '#18151f'
const TEXT_COLOR = '#f1eef7'
const MUTED_COLOR = '#9b93ab'
const ACCENT_COLOR = '#d8b24c'
const DIVIDER_COLOR = 'rgba(255,255,255,0.12)'

const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const TITLE_FONT = `700 20px ${FONT_STACK}`
const SUBTITLE_FONT = `600 14px ${FONT_STACK}`
const META_FONT = `600 13px ${FONT_STACK}`
const BODY_FONT = `400 17px ${FONT_STACK}`
const FOOTER_FONT = `500 12px ${FONT_STACK}`

const TITLE_HEIGHT = 26
const SUBTITLE_HEIGHT = 20
const META_LINE_HEIGHT = 18
const BODY_LINE_HEIGHT = 24
const IMAGE_GAP = 12
const COMMENT_GAP = 24
const FOOTER_HEIGHT = 44
const ATTACHMENT_MAX_HEIGHT = 320

const SPOILER_MARKER = /\[spoiler #(\d+)\]/g

// Spoiler-masking exists to protect *other* readers in the thread who
// haven't caught up -- it has nothing to protect the author from. Since
// this card only ever leaves the app at the author's own, explicit
// choice, every spoiler block renders inline here rather than staying
// hidden behind its usual tap-to-reveal chip.
export function revealedBody(body: string, blocks: ExportableComment['spoiler_blocks']): string {
  const byOrdinal = new Map(blocks.map((b) => [b.ordinal, b.content]))
  return body.replace(SPOILER_MARKER, (_, n) => byOrdinal.get(Number(n)) ?? '[spoiler]')
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    if (paragraph === '') {
      lines.push('')
      continue
    }
    let current = ''
    for (const word of paragraph.split(' ')) {
      const candidate = current ? `${current} ${word}` : word
      if (current && ctx.measureText(candidate).width > maxWidth) {
        lines.push(current)
        current = word
      } else {
        current = candidate
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

async function resolveAttachmentUrl(att: {
  storage_path: string | null
  gif_url: string | null
}): Promise<string | null> {
  if (att.gif_url) return att.gif_url
  if (!att.storage_path) return null
  const { data, error } = await supabase.storage
    .from('comment-attachments')
    .createSignedUrl(att.storage_path, 3600)
  if (error) return null
  return data.signedUrl
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso)
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit' },
  )}`
}

type DrawOp =
  | { type: 'text'; x: number; y: number; text: string; font: string; color: string }
  | { type: 'divider'; y: number }
  | { type: 'image'; x: number; y: number; width: number; height: number; el: HTMLImageElement }

// Loads attachments and lays everything out against a throwaway measuring
// context first, recording absolute draw positions -- then the real canvas
// (sized to exactly what got laid out) just replays those positions, so
// there's only one place that computes "how tall is this block" and the
// measurement can never drift from the drawing.
export async function renderChapterThoughtsImage(
  bookTitle: string,
  chapterLabel: string,
  comments: ExportableComment[],
): Promise<Blob> {
  const measureCanvas = document.createElement('canvas')
  const mctx = measureCanvas.getContext('2d')!
  const contentWidth = CARD_WIDTH - PADDING * 2

  const ops: DrawOp[] = []
  let y = PADDING

  ops.push({ type: 'text', x: PADDING, y, text: bookTitle, font: TITLE_FONT, color: TEXT_COLOR })
  y += TITLE_HEIGHT
  ops.push({ type: 'text', x: PADDING, y, text: chapterLabel, font: SUBTITLE_FONT, color: ACCENT_COLOR })
  y += SUBTITLE_HEIGHT + 16
  ops.push({ type: 'divider', y })
  y += 20

  for (const comment of comments) {
    const metaParts: string[] = []
    if (comment.replyToName) metaParts.push(`↩ Reply to ${comment.replyToName}`)
    if (comment.is_prediction) metaParts.push('🔮 Prediction')
    metaParts.push(formatTimestamp(comment.created_at))

    ops.push({
      type: 'text',
      x: PADDING,
      y,
      text: metaParts.join('   ·   '),
      font: META_FONT,
      color: MUTED_COLOR,
    })
    y += META_LINE_HEIGHT + 8

    mctx.font = BODY_FONT
    const lines = wrapText(mctx, revealedBody(comment.body, comment.spoiler_blocks), contentWidth)
    for (const line of lines) {
      ops.push({ type: 'text', x: PADDING, y, text: line, font: BODY_FONT, color: TEXT_COLOR })
      y += BODY_LINE_HEIGHT
    }

    const attachment = comment.comment_attachments[0]
    if (attachment) {
      const url = await resolveAttachmentUrl(attachment)
      if (url) {
        try {
          const img = await loadImage(url)
          const scale = Math.min(contentWidth / img.width, ATTACHMENT_MAX_HEIGHT / img.height, 1)
          const width = img.width * scale
          const height = img.height * scale
          y += IMAGE_GAP
          ops.push({ type: 'image', x: PADDING, y, width, height, el: img })
          y += height
        } catch {
          // Broken/expired attachment URL -- skip the image, keep the text.
        }
      }
    }

    y += COMMENT_GAP / 2
    ops.push({ type: 'divider', y })
    y += COMMENT_GAP / 2
  }

  y += FOOTER_HEIGHT - COMMENT_GAP / 2
  ops.push({
    type: 'text',
    x: CARD_WIDTH / 2,
    y: y - FOOTER_HEIGHT + 16,
    text: '📖 Shared from Not A Book Club',
    font: FOOTER_FONT,
    color: MUTED_COLOR,
  })

  const totalHeight = y

  const canvas = document.createElement('canvas')
  canvas.width = CARD_WIDTH * DPR
  canvas.height = totalHeight * DPR
  const ctx = canvas.getContext('2d')!
  ctx.scale(DPR, DPR)
  ctx.textBaseline = 'top'
  ctx.fillStyle = BG_COLOR
  ctx.fillRect(0, 0, CARD_WIDTH, totalHeight)

  for (const op of ops) {
    if (op.type === 'divider') {
      ctx.strokeStyle = DIVIDER_COLOR
      ctx.beginPath()
      ctx.moveTo(PADDING, op.y)
      ctx.lineTo(CARD_WIDTH - PADDING, op.y)
      ctx.stroke()
    } else if (op.type === 'image') {
      ctx.drawImage(op.el, op.x, op.y, op.width, op.height)
    } else {
      ctx.font = op.font
      ctx.fillStyle = op.color
      const isFooter = op.font === FOOTER_FONT
      ctx.textAlign = isFooter ? 'center' : 'left'
      ctx.fillText(op.text, op.x, op.y)
      ctx.textAlign = 'left'
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Export failed.'))), 'image/png')
  })
}

// Hands the image to the OS share sheet when the platform supports sharing
// files (so the recipient picker -- Messages, etc. -- comes up directly);
// falls back to a plain download anywhere that isn't available (desktop
// browsers, mostly), since there's no share sheet to hand it to there.
export async function shareOrDownloadImage(
  blob: Blob,
  filename: string,
  shareTitle: string,
): Promise<void> {
  const file = new File([blob], filename, { type: 'image/png' })

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: shareTitle })
      return
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      // Fall through to download on any other share failure.
    }
  }

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
