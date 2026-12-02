'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'

// Tela de postagem no TikTok. Segue as regras de UX da Content Posting API
// (necessárias para o app ser auditado): mostra a conta que vai receber o
// vídeo, deixa escolher título, visibilidade (sem valor padrão), interações
// (todas desmarcadas), divulgação de conteúdo comercial, mostra a prévia e o
// texto de consentimento, e só envia depois do clique em "Post".
// Textos em português (a auditoria do TikTok já foi aprovada); os nomes
// oficiais (Music Usage Confirmation, Branded Content Policy) ficam como links.

interface CreatorInfo {
  ok: boolean
  error?: string
  audited: boolean
  creator: { nickname: string; username: string; avatar: string | null }
  privacyOptions: string[]
  commentDisabled: boolean
  duetDisabled: boolean
  stitchDisabled: boolean
  maxVideoSeconds: number | null
}

const PRIVACY_LABEL: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Todos',
  MUTUAL_FOLLOW_FRIENDS: 'Amigos',
  FOLLOWER_OF_CREATOR: 'Seguidores',
  SELF_ONLY: 'Somente eu',
}

const MUSIC_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en'
const BRANDED_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en'

function driveId(url: string): string | null {
  const m = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([^/?&]+)/)
  return m ? m[1] : null
}

export function TikTokPostDialog({
  clientId,
  contentId,
  videoUrl,
  defaultTitle,
  onClose,
}: {
  clientId: string
  contentId: string
  videoUrl: string
  defaultTitle: string
  onClose: () => void
}) {
  const [info, setInfo] = useState<CreatorInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  // A legenda do Instagram pode trazer negrito em markdown (**texto**), que o
  // TikTok mostraria com os asteriscos. O título continua editável.
  const [title, setTitle] = useState(
    defaultTitle.replace(/\*\*([\s\S]+?)\*\*|__([\s\S]+?)__/g, '$1$2').replace(/\*/g, '').trim().slice(0, 2200),
  )
  const [privacy, setPrivacy] = useState('') // sem padrão: a pessoa escolhe
  const [comment, setComment] = useState(false)
  const [duet, setDuet] = useState(false)
  const [stitch, setStitch] = useState(false)
  const [disclose, setDisclose] = useState(false)
  const [yourBrand, setYourBrand] = useState(false)
  const [branded, setBranded] = useState(false)
  const [duration, setDuration] = useState<number | null>(null)

  const [posting, setPosting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; msg: string; draft?: boolean } | null>(null)
  const [copied, setCopied] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)

  // Dados da conta: consultados toda vez que a tela abre (exigência do TikTok)
  useEffect(() => {
    let alive = true
    fetch(`/api/tiktok/creator-info?cliente=${clientId}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return
        if (d.ok) setInfo(d)
        else setLoadError(d.error ?? 'Não foi possível carregar a conta do TikTok.')
      })
      .catch(() => alive && setLoadError('Não foi possível carregar a conta do TikTok.'))
    return () => { alive = false }
  }, [clientId])

  const drive = driveId(videoUrl)
  const tooLong = !!(info?.maxVideoSeconds && duration && duration > info.maxVideoSeconds)
  const commercialInvalid = disclose && !yourBrand && !branded
  const privateWithBranded = privacy === 'SELF_ONLY' && branded
  const canDraft = !!info && !tooLong && !posting && !result?.ok
  const canPost = !!info && !!privacy && !tooLong && !commercialInvalid && !privateWithBranded && !posting && !result?.ok

  const label = useMemo(() => {
    if (!disclose) return null
    if (branded) return "Seu vídeo será rotulado como 'Parceria paga'"
    if (yourBrand) return "Seu vídeo será rotulado como 'Conteúdo promocional'"
    return null
  }, [disclose, branded, yourBrand])

  const post = async (mode: 'direct' | 'draft' = 'direct') => {
    setPosting(true)
    setResult(null)
    try {
      const res = await fetch(`/api/contents/${contentId}/tiktok`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          title,
          privacy_level: privacy,
          disable_comment: !comment,
          disable_duet: !duet,
          disable_stitch: !stitch,
          commercial: { enabled: disclose, your_brand: yourBrand, branded_content: branded },
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'Não foi possível publicar no TikTok.')
      setResult({
        ok: true,
        draft: !!data.rascunho,
        msg: data.rascunho
          ? 'Enviado para os rascunhos do TikTok. Abra o app do TikTok no celular (conta da Sua Mídia), toque na notificação ou em "Caixa de entrada", cole a legenda e publique como "Todos".'
          : data.concluido
          ? 'Publicado. Pode levar alguns minutos para aparecer no seu perfil.'
          : `Enviado ao TikTok (${data.status}). Pode levar alguns minutos para ser processado e aparecer no seu perfil.`,
      })
    } catch (e) {
      setResult({ ok: false, msg: e instanceof Error ? e.message : 'Não foi possível publicar no TikTok.' })
    } finally {
      setPosting(false)
    }
  }

  const box = 'rounded-lg border border-white/10 bg-white/[0.03] p-3'
  const off = 'opacity-40 cursor-not-allowed'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#0f1729] text-slate-200">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <h2 className="text-base font-semibold text-white">Publicar no TikTok</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-white" aria-label="Fechar"><X className="h-5 w-5" /></button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm">
          {!info && !loadError && (
            <p className="flex items-center gap-2 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Carregando a conta do TikTok…</p>
          )}

          {loadError && (
            <p className="rounded-lg border border-red-500/30 bg-red-950/30 px-3 py-2 text-red-300">
              {loadError} Esta conta pode não conseguir publicar agora. Tente novamente mais tarde.
            </p>
          )}

          {info && (
            <>
              {/* Conta que vai receber o vídeo */}
              <div className={`${box} flex items-center gap-3`}>
                {info.creator.avatar && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={info.creator.avatar} alt="" className="h-9 w-9 rounded-full" />
                )}
                <div>
                  <p className="text-xs text-slate-500">Publicando em</p>
                  <p className="font-semibold text-white">{info.creator.nickname || info.creator.username}</p>
                </div>
              </div>

              {/* Prévia */}
              <div>
                {drive ? (
                  <iframe src={`https://drive.google.com/file/d/${drive}/preview`} className="aspect-[9/16] max-h-80 w-full rounded-lg border border-white/10" allow="autoplay" />
                ) : (
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    controls
                    preload="metadata"
                    onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
                    className="max-h-80 w-full rounded-lg border border-white/10 bg-black"
                  />
                )}
                {tooLong && (
                  <p className="mt-1 text-xs text-red-300">
                    Este vídeo é maior que os {info.maxVideoSeconds}s que esta conta pode publicar. Use um vídeo mais curto.
                  </p>
                )}
              </div>

              {/* Título */}
              <div className="space-y-1">
                <div className="flex justify-between">
                  <label className="text-xs font-medium text-slate-400">Título</label>
                  <span className="text-[11px] text-slate-600">{title.length}/2200</span>
                </div>
                <textarea
                  value={title}
                  onChange={(e) => setTitle(e.target.value.slice(0, 2200))}
                  rows={3}
                  className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white"
                />
              </div>

              {/* Visibilidade: sem valor padrão */}
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400">Quem pode ver este vídeo</label>
                <select
                  value={privacy}
                  onChange={(e) => setPrivacy(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white"
                >
                  <option value="" disabled>Escolha quem pode ver este vídeo</option>
                  {info.privacyOptions.map((o) => (
                    <option key={o} value={o} disabled={o === 'SELF_ONLY' && branded} title={o === 'SELF_ONLY' && branded ? 'Conteúdo de marca não pode ficar como "Somente eu".' : undefined}>
                      {PRIVACY_LABEL[o] ?? o}{o === 'SELF_ONLY' && branded ? ' (indisponível para conteúdo de marca)' : ''}
                    </option>
                  ))}
                </select>
                {!info.audited && (
                  <p className="text-[11px] text-amber-300/80">O app ainda está em análise no TikTok: por enquanto os vídeos só podem ser publicados como &quot;Somente eu&quot;.</p>
                )}
              </div>

              {/* Interações: todas desmarcadas */}
              <div className="space-y-1">
                <p className="text-xs font-medium text-slate-400">Permitir que as pessoas</p>
                <div className="flex flex-wrap gap-4">
                  <label className={`flex items-center gap-2 ${info.commentDisabled ? off : ''}`}>
                    <input type="checkbox" checked={comment} disabled={info.commentDisabled} onChange={(e) => setComment(e.target.checked)} className="h-4 w-4" /> Comentem
                  </label>
                  <label className={`flex items-center gap-2 ${info.duetDisabled ? off : ''}`}>
                    <input type="checkbox" checked={duet} disabled={info.duetDisabled} onChange={(e) => setDuet(e.target.checked)} className="h-4 w-4" /> Façam Dueto
                  </label>
                  <label className={`flex items-center gap-2 ${info.stitchDisabled ? off : ''}`}>
                    <input type="checkbox" checked={stitch} disabled={info.stitchDisabled} onChange={(e) => setStitch(e.target.checked)} className="h-4 w-4" /> Façam Stitch
                  </label>
                </div>
              </div>

              {/* Divulgação de conteúdo comercial */}
              <div className={box}>
                <label
                  className="flex items-center justify-between gap-3"
                  title="Ative para informar que este vídeo promove produtos ou serviços em troca de algo de valor. O vídeo pode promover você mesmo, um terceiro ou os dois."
                >
                  <span className="font-medium text-white">Divulgar conteúdo do vídeo</span>
                  <input
                    type="checkbox"
                    checked={disclose}
                    onChange={(e) => {
                      setDisclose(e.target.checked)
                      if (!e.target.checked) { setYourBrand(false); setBranded(false) }
                    }}
                    className="h-4 w-4"
                  />
                </label>
                <p className="mt-1 text-[11px] text-slate-500">
                  Ative para informar que este vídeo promove produtos ou serviços em troca de algo de valor. O vídeo pode promover você mesmo, um terceiro ou os dois.
                </p>

                {disclose && (
                  <div className="mt-3 space-y-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={yourBrand} onChange={(e) => setYourBrand(e.target.checked)} className="h-4 w-4" />
                      Sua marca <span className="text-[11px] text-slate-500">(você está promovendo a si mesmo ou o seu próprio negócio)</span>
                    </label>
                    <label className={`flex items-center gap-2 ${privacy === 'SELF_ONLY' ? off : ''}`} title={privacy === 'SELF_ONLY' ? 'Conteúdo de marca não pode ficar como "Somente eu".' : undefined}>
                      <input type="checkbox" checked={branded} disabled={privacy === 'SELF_ONLY'} onChange={(e) => setBranded(e.target.checked)} className="h-4 w-4" />
                      Conteúdo de marca <span className="text-[11px] text-slate-500">(você está promovendo outra marca ou um terceiro)</span>
                    </label>
                    {privacy === 'SELF_ONLY' && (
                      <p className="text-[11px] text-amber-300/80">Conteúdo de marca não pode ficar como &quot;Somente eu&quot;.</p>
                    )}
                    {commercialInvalid && (
                      <p className="text-[11px] text-red-300">Indique se o conteúdo promove você mesmo, um terceiro ou os dois.</p>
                    )}
                    {label && <p className="text-xs text-sky-300">{label}</p>}
                  </div>
                )}
              </div>

              {/* Consentimento */}
              <p className="text-xs text-slate-400">
                {branded ? (
                  <>Ao publicar, você concorda com a <a href={BRANDED_URL} target="_blank" rel="noreferrer" className="text-sky-300 underline">Política de Conteúdo de Marca</a> e com a <a href={MUSIC_URL} target="_blank" rel="noreferrer" className="text-sky-300 underline">Confirmação de Uso de Música</a> do TikTok.</>
                ) : (
                  <>Ao publicar, você concorda com a <a href={MUSIC_URL} target="_blank" rel="noreferrer" className="text-sky-300 underline">Confirmação de Uso de Música</a> do TikTok.</>
                )}
              </p>

              <p className="text-[11px] text-slate-500">
                Depois de publicar, pode levar alguns minutos para o vídeo ser processado e aparecer no seu perfil.
              </p>

              {result && (
                <p className={`rounded-lg border px-3 py-2 text-xs ${result.ok ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300' : 'border-red-500/30 bg-red-950/30 text-red-300'}`}>
                  {result.msg}
                </p>
              )}
              {result?.ok && result.draft && (
                <button
                  type="button"
                  onClick={async () => { try { await navigator.clipboard.writeText(title); setCopied(true) } catch { /* sem permissão da área de transferência */ } }}
                  className="rounded-full border border-white/15 px-4 py-1.5 text-xs text-slate-200 hover:bg-white/5"
                >
                  {copied ? '✓ Legenda copiada' : 'Copiar legenda'}
                </button>
              )}

              <p className="text-[11px] text-slate-500">
                Se a publicação direta ainda não estiver liberada pelo TikTok, use &quot;Enviar como rascunho&quot;: o vídeo vai para o app do TikTok e você publica por lá.
              </p>

              <div className="flex flex-wrap justify-end gap-3 pt-1">
                <button onClick={onClose} className="rounded-full border border-white/15 px-5 py-2 text-sm text-slate-300 hover:bg-white/5">
                  {result?.ok ? 'Fechar' : 'Cancelar'}
                </button>
                <button
                  onClick={() => post('draft')}
                  disabled={!canDraft}
                  title="O vídeo vai para a caixa de entrada do app do TikTok e você publica por lá"
                  className="rounded-full border border-cyan-400/40 px-5 py-2 text-sm text-cyan-200 hover:bg-cyan-400/10 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Enviar como rascunho
                </button>
                <button
                  onClick={() => post('direct')}
                  disabled={!canPost}
                  className="flex items-center gap-2 rounded-full px-6 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40"
                  style={{ background: 'linear-gradient(to right, #25f4ee, #fe2c55)' }}
                >
                  {posting ? <><Loader2 className="h-4 w-4 animate-spin" /> Publicando…</> : 'Publicar'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
