/**
 * Envio de um reel para o TikTok (Direct Post ou rascunho).
 *
 * Usado pelo botão "Enviar para o TikTok" do painel (rota /api/contents/[id]/tiktok)
 * e pela publicação automática (publish-now, logo depois do Instagram/Facebook).
 * Baixa o vídeo, sobe em partes e acompanha o processamento por até ~90 s,
 * então chame de um lugar com maxDuration alto.
 */

import { createServiceClient } from '@/lib/supabase/server'
import { rehostIfDriveVideo } from '@/lib/rehost-video'
import { getTikTokAccessToken, tiktokPost } from '@/lib/tiktok'
import { remoteVideoSeconds } from '@/lib/video-duration'

const SINGLE_CHUNK_MAX = 64 * 1024 * 1024
const BIG_CHUNK = 32 * 1024 * 1024

export interface TikTokPostOptions {
  mode?: 'direct' | 'draft'
  /** Publicação automática: público para todos, interações liberadas, sem divulgação comercial. */
  auto?: boolean
  title?: string
  privacy_level?: string
  disable_comment?: boolean
  disable_duet?: boolean
  disable_stitch?: boolean
  commercial?: { enabled?: boolean; your_brand?: boolean; branded_content?: boolean }
}

export interface TikTokPostResult {
  status: number
  body: Record<string, unknown>
}

function isVideoUrl(url: string | null | undefined): boolean {
  return !!url && /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)
}

async function saveResult(contentId: string, patch: Record<string, string | null>) {
  await createServiceClient().from('contents').update(patch).eq('id', contentId)
}

async function fail(contentId: string, message: string, status = 502): Promise<TikTokPostResult> {
  await saveResult(contentId, { tiktok_status: 'FAILED', tiktok_publish_error: message })
  return { status, body: { ok: false, error: message } }
}

// Mensagens em português para os erros mais comuns do TikTok
function explain(code: string | undefined, message: string | undefined): string {
  if (code === 'unaudited_client_can_only_post_to_private_accounts') {
    return 'O TikTok ainda não liberou a publicação direta deste app (falta a auditoria do Direct Post). Use "Enviar como rascunho" e publique pelo app do TikTok.'
  }
  if (code === 'spam_risk_too_many_posts') return 'O TikTok limitou os envios de hoje (muitos posts). Tente amanhã.'
  if (code === 'access_token_invalid' || code === 'scope_not_authorized') {
    return 'A conexão com o TikTok não tem esta permissão. Conecte de novo em Integrações (Conectar TikTok) e tente outra vez.'
  }
  return message ? `TikTok: ${message}` : `TikTok: erro ${code ?? 'desconhecido'}`
}

/**
 * A publicação automática só vale para reel de cliente com TikTok conectado,
 * e só uma vez por post (tiktok_status vazio). Para desligar tudo de uma vez:
 * variável TIKTOK_AUTO_POST=false na Vercel.
 */
export async function shouldAutoPostToTikTok(contentId: string): Promise<boolean> {
  if (process.env.TIKTOK_AUTO_POST === 'false') return false
  if (process.env.TIKTOK_AUDITED !== 'true') return false
  const supabase = createServiceClient()
  const { data: content } = await supabase
    .from('contents')
    .select('client_id, type, tiktok_status')
    .eq('id', contentId)
    .single()
  if (!content || content.type !== 'reel' || content.tiktok_status) return false
  const { data: conn } = await supabase
    .from('tiktok_connections')
    .select('client_id')
    .eq('client_id', content.client_id)
    .maybeSingle()
  return !!conn
}

export async function postContentToTikTok(contentId: string, opts: TikTokPostOptions = {}): Promise<TikTokPostResult> {
  const supabase = createServiceClient()
  let draft = opts.mode === 'draft'
  const yourBrand = !opts.auto && !!(opts.commercial?.enabled && opts.commercial.your_brand)
  const brandedContent = !opts.auto && !!(opts.commercial?.enabled && opts.commercial.branded_content)
  if (!opts.auto && opts.commercial?.enabled && !yourBrand && !brandedContent) {
    return fail(contentId, 'Marque "Sua marca" ou "Conteúdo de marca" na divulgação comercial.', 400)
  }

  const { data: content } = await supabase
    .from('contents')
    .select('id, client_id, type, title, caption, generated_image_url, media_urls')
    .eq('id', contentId)
    .single()
  if (!content) return { status: 404, body: { error: 'Conteúdo não encontrado' } }

  const { token, error: tokenError } = await getTikTokAccessToken(content.client_id)
  if (!token) return fail(contentId, tokenError ?? 'TikTok não conectado', 400)

  // Fonte do vídeo: link do campo principal, ou o primeiro item de media_urls
  const media = Array.isArray(content.media_urls) ? (content.media_urls as string[]) : []
  const source: string | null = content.generated_image_url || media[0] || null
  if (!source) return fail(contentId, 'Este conteúdo não tem vídeo.', 400)

  const videoUrl = await rehostIfDriveVideo(source, content.client_id)
  if (!videoUrl || /drive\.google\.com/.test(videoUrl)) {
    return fail(contentId, 'Não consegui baixar o vídeo do Drive. Suba o vídeo pelo computador e tente de novo.')
  }
  if (content.type !== 'reel' && !isVideoUrl(videoUrl)) {
    return fail(contentId, 'O TikTok só recebe vídeo por aqui (imagens ainda não).', 400)
  }

  // 1) Que tipos de visibilidade esta conta aceita? (rascunho não escolhe visibilidade)
  const creator = draft ? null : await tiktokPost('/post/publish/creator_info/query/', token, {})
  if (creator?.error?.code && creator.error.code !== 'ok') {
    return fail(contentId, explain(creator.error.code, creator.error.message))
  }
  const options: string[] = creator?.data?.privacy_level_options ?? []
  const maxSeconds = Number(creator?.data?.max_video_post_duration_sec ?? 0) || null

  // Enquanto o app não for auditado o TikTok só aceita SELF_ONLY (e recusa
  // qualquer outro nível mesmo que a lista de opções o ofereça). Depois da
  // auditoria, definir TIKTOK_AUDITED=true na Vercel.
  const audited = process.env.TIKTOK_AUDITED === 'true'
  let requested = opts.privacy_level
  if (opts.auto && !draft) {
    if (options.includes('PUBLIC_TO_EVERYONE')) requested = 'PUBLIC_TO_EVERYONE'
    else draft = true // conta sem opção pública: vai para os rascunhos e a pessoa publica no app
  }
  const privacy = requested ?? 'SELF_ONLY'
  if (!draft && requested && options.length && !options.includes(requested)) {
    return fail(contentId, 'Essa visibilidade não está disponível para esta conta do TikTok.', 400)
  }
  if (!draft && !audited && privacy !== 'SELF_ONLY') {
    return fail(contentId, 'O app do TikTok ainda não foi auditado: por enquanto só dá para publicar como "Somente eu".', 400)
  }
  if (!draft && brandedContent && privacy === 'SELF_ONLY') {
    return fail(contentId, 'Conteúdo de marca não pode ser "Somente eu". Escolha outra visibilidade.', 400)
  }

  // Duração máxima da conta (o TikTok recusa vídeo maior e a mensagem dele é vaga)
  if (opts.auto && maxSeconds) {
    const seconds = await remoteVideoSeconds(videoUrl)
    if (seconds && seconds > maxSeconds) {
      return fail(contentId, `Vídeo com ${Math.round(seconds)} s: esta conta do TikTok aceita até ${maxSeconds} s.`, 400)
    }
  }

  // 2) Baixa o vídeo
  const file = await fetch(videoUrl, { signal: AbortSignal.timeout(120_000) })
  if (!file.ok) return fail(contentId, `Não consegui baixar o vídeo (${file.status}).`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const size = bytes.byteLength
  const mime = file.headers.get('content-type')?.startsWith('video/') ? file.headers.get('content-type')! : 'video/mp4'

  const chunkSize = size <= SINGLE_CHUNK_MAX ? size : BIG_CHUNK
  const totalChunks = Math.max(1, Math.floor(size / chunkSize)) // a última parte absorve o resto

  // 3) Inicia o envio
  const title = (opts.title ?? content.caption ?? content.title ?? '').toString().slice(0, 2200)
  // Rascunho: vai para a caixa de entrada do app do TikTok; título, visibilidade
  // e interações são definidos pela pessoa ao publicar no próprio app.
  const sourceInfo = { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunks }
  const init = draft
    ? await tiktokPost('/post/publish/inbox/video/init/', token, { source_info: sourceInfo })
    : await tiktokPost('/post/publish/video/init/', token, {
        post_info: {
          title,
          privacy_level: privacy,
          disable_duet: !!opts.disable_duet,
          disable_stitch: !!opts.disable_stitch,
          disable_comment: !!opts.disable_comment,
          brand_organic_toggle: yourBrand,
          brand_content_toggle: brandedContent,
        },
        source_info: sourceInfo,
      })
  const publishId: string | undefined = init?.data?.publish_id
  const uploadUrl: string | undefined = init?.data?.upload_url
  if (!publishId || !uploadUrl) {
    return fail(contentId, explain(init?.error?.code, init?.error?.message))
  }
  await saveResult(contentId, { tiktok_publish_id: publishId, tiktok_status: 'UPLOADING', tiktok_publish_error: null })

  // 4) Sobe as partes
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize
    const end = i === totalChunks - 1 ? size - 1 : start + chunkSize - 1
    const part = bytes.slice(start, end + 1)
    const put = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': mime,
        'Content-Length': String(part.byteLength),
        'Content-Range': `bytes ${start}-${end}/${size}`,
      },
      body: part,
    })
    if (!put.ok && put.status !== 201 && put.status !== 206) {
      return fail(contentId, `Falha ao enviar o vídeo ao TikTok (parte ${i + 1}, HTTP ${put.status}).`)
    }
  }

  // 5) Acompanha o processamento por até ~90s
  let status = 'PROCESSING_UPLOAD'
  let failReason: string | undefined
  for (let i = 0; i < 18; i++) {
    await new Promise((r) => setTimeout(r, 5000))
    const st = await tiktokPost('/post/publish/status/fetch/', token, { publish_id: publishId })
    status = st?.data?.status ?? status
    if (status === 'PUBLISH_COMPLETE' || status === 'SEND_TO_USER_INBOX' || status === 'FAILED') {
      failReason = st?.data?.fail_reason
      break
    }
  }

  if (status === 'FAILED') return fail(contentId, `TikTok recusou o vídeo: ${failReason ?? 'motivo não informado'}`)

  await saveResult(contentId, { tiktok_status: status, tiktok_publish_error: null })
  return {
    status: 200,
    body: {
      ok: true,
      status,
      privacy: draft ? null : privacy,
      publish_id: publishId,
      rascunho: draft,
      concluido: status === 'PUBLISH_COMPLETE' || status === 'SEND_TO_USER_INBOX',
    },
  }
}
