import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { rehostIfDriveVideo, rehostMediaUrls } from '@/lib/rehost-video'
import {
  listSubfolders,
  listFiles,
  downloadFileContent,
  renameFile,
  publicFileUrl,
  type DriveFile,
} from '@/lib/google-drive'

export const dynamic = 'force-dynamic'
// O scan cresce com o número de pastas de dia acumuladas no mês — o
// cron-job.org (limite fixo de 30s) mostra "Failed (timeout)" bem antes
// disso, mas o Vercel continua rodando em segundo plano até aqui.
export const maxDuration = 300

const MESES = [
  'JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO',
  'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO',
]

// Por quanto tempo um JSON pulado por "arquivo não encontrado" é reavaliado
const SKIP_RETRY_MS = 3 * 24 * 60 * 60 * 1000

// Pasta de dia no formato "DD-MM"
const DAY_FOLDER = /^(\d{2})-(\d{2})$/

interface DayPostJson {
  type: 'imagem' | 'reel' | 'story' | 'carrossel'
  caption?: string
  title?: string
  scheduled_time?: string
  files: string[] // nomes dos arquivos, exatamente como aparecem no Drive
}

function normalize(s: string): string {
  return s.trim().toUpperCase()
}

async function processJsonFile(
  client: { id: string; name: string },
  jsonFile: DriveFile,
  dayFiles: DriveFile[],
  scheduledDate: string,
  supabase: ReturnType<typeof createServiceClient>,
  autoApprove = false,
): Promise<{ status: 'imported' | 'skipped' | 'error'; reason?: string; contentId?: string }> {
  let parsed: DayPostJson
  try {
    const raw = await downloadFileContent(jsonFile.id)
    parsed = JSON.parse(raw)
  } catch (e: any) {
    return { status: 'error', reason: `JSON inválido: ${e.message}` }
  }

  if (!['imagem', 'reel', 'story', 'carrossel'].includes(parsed.type)) {
    return { status: 'skipped', reason: `Tipo inválido: "${parsed.type}"` }
  }

  // Story normalmente não tem legenda — a trava de legenda vazia só vale
  // pros tipos que realmente precisam de texto.
  const caption = (parsed.caption ?? '').trim()
  if (!caption && parsed.type !== 'story') {
    return { status: 'skipped', reason: 'Legenda vazia no .json' }
  }
  if (!parsed.files || parsed.files.length === 0) {
    return { status: 'skipped', reason: 'Nenhum arquivo de mídia listado no .json' }
  }

  // Resolve cada nome de arquivo citado para o ID real na pasta do dia
  const resolved: DriveFile[] = []
  for (const fname of parsed.files) {
    const match = dayFiles.find((f) => f.name === fname)
    if (!match) {
      return { status: 'skipped', reason: `Arquivo "${fname}" citado no .json não encontrado na pasta` }
    }
    resolved.push(match)
  }

  const urls = resolved.map((f) => publicFileUrl(f.id))
  const isMultiFile = urls.length > 1

  let generatedImageUrl: string | null = null
  let mediaUrls: string[] | null = null

  if (parsed.type === 'reel') {
    generatedImageUrl = await rehostIfDriveVideo(urls[0], client.id)
    if (!generatedImageUrl || generatedImageUrl.includes('drive.google.com')) {
      return { status: 'error', reason: 'Falha ao re-hospedar o vídeo do Drive (arquivo indisponível ou muito grande)' }
    }
  } else if (isMultiFile || parsed.type === 'carrossel' || parsed.type === 'story') {
    // Story pode ter frame em vídeo — sem rehost, o preview na aprovação só
    // mostra a miniatura do Drive, sem tocar. rehostMediaUrls identifica
    // sozinho quais frames são vídeo e rehospeda só esses; imagem passa direto.
    mediaUrls = await rehostMediaUrls(urls, client.id)
  } else {
    generatedImageUrl = urls[0]
  }

  const title = parsed.title?.trim() || `${parsed.type} ${scheduledDate.split('-').reverse().slice(0, 2).join('-')}`

  const { data: content, error } = await supabase
    .from('contents')
    .insert({
      client_id: client.id,
      type: parsed.type,
      title,
      caption,
      scheduled_date: scheduledDate,
      scheduled_time: parsed.scheduled_time || null,
      // Story segue o fluxo padrão: fica "scheduled" e é aprovado
      // automaticamente quando o cliente aprova qualquer post do mesmo dia
      // (ver src/app/api/public-approval/route.ts). Não vai para a tela de
      // aprovação individual — só os demais tipos vão direto pro cliente.
      //
      // Cliente com aprovação automática (clients.drive_auto_approve — hoje só a
      // Sua Mídia): tudo entra já aprovado, story incluso, e vai direto para a
      // fila do cron de publicação (que só pega approved_by_client).
      status: autoApprove ? 'approved_by_client' : parsed.type === 'story' ? 'scheduled' : 'sent_to_client',
      requires_client_approval: false,
      generated_image_url: generatedImageUrl,
      media_urls: mediaUrls,
    })
    .select('id')
    .single()

  if (error || !content) {
    return { status: 'error', reason: `Erro ao salvar no banco: ${error?.message}` }
  }

  // Marca como processado — renomear é redundante com o registro em
  // drive_imports, mas deixa visível pra quem olhar a pasta manualmente.
  try {
    await renameFile(jsonFile.id, jsonFile.name.replace(/\.json$/i, '.importado.json'))
  } catch {
    // Não bloqueia a importação se o rename falhar
  }

  return { status: 'imported', contentId: content.id }
}

export async function GET(req: NextRequest) {
  const secret = req.headers.get('x-cron-secret')
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()

  const { data: clients } = await supabase
    .from('clients')
    .select('id, name, drive_folder_id')
    .not('drive_folder_id', 'is', null)

  // Aprovação automática: consulta separada e tolerante — se a migration_v16 ainda
  // não foi aplicada a coluna não existe, e o importador segue normal (ninguém é
  // aprovado automaticamente).
  const { data: autoRows } = await supabase.from('clients').select('id').eq('drive_auto_approve', true)
  const autoApproveIds = new Set((autoRows ?? []).map((r: { id: string }) => r.id))

  // Clientes em paralelo — o tempo todo é dominado por chamadas ao Drive, e
  // um scan sequencial de vários clientes já estourou o timeout do
  // cron-job.org (30s) mesmo sem nada para importar.
  async function processClient(client: { id: string; name: string; drive_folder_id: string | null }) {
    const entries: Record<string, unknown>[] = []
    try {
      const now = new Date()

      // Estrutura real no Drive: Cliente / Ano / Mês / Dia
      // Varre o mês atual E o seguinte: o conteúdo de outubro costuma ser
      // colocado no Drive ainda em setembro, e olhar só o mês corrente fazia
      // ele esperar até dia 1º pra ser importado.
      const yearFolders = await listSubfolders(client.drive_folder_id!)
      const targets = [
        { year: now.getFullYear(), month: now.getMonth(), required: true },
        {
          year: now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear(),
          month: (now.getMonth() + 1) % 12,
          required: false, // mês seguinte ainda pode nem ter pasta — não é erro
        },
      ]

      const dayJobs: { dayFolder: DriveFile; year: number }[] = []
      for (const t of targets) {
        const yearName = String(t.year)
        const yearFolder = yearFolders.find((f) => f.name.trim() === yearName)
        if (!yearFolder) {
          if (t.required) entries.push({ client: client.name, error: `Pasta do ano "${yearName}" não encontrada` })
          continue
        }

        const monthFolders = await listSubfolders(yearFolder.id)
        const monthName = MESES[t.month]
        const monthFolder = monthFolders.find((f) => normalize(f.name) === monthName)
        if (!monthFolder) {
          if (t.required) entries.push({ client: client.name, error: `Pasta do mês "${monthName}" não encontrada dentro de ${yearName}` })
          continue
        }

        const dayFolders = await listSubfolders(monthFolder.id)
        for (const dayFolder of dayFolders) dayJobs.push({ dayFolder, year: t.year })
      }

      // Pastas de dia também em paralelo — são independentes entre si.
      await Promise.all(dayJobs.map(async ({ dayFolder, year }) => {
        const match = dayFolder.name.match(DAY_FOLDER)
        if (!match) return
        const [, dd, mm] = match
        const scheduledDate = `${year}-${mm}-${dd}`

        const dayFiles = await listFiles(dayFolder.id)
        const jsonFiles = dayFiles.filter(
          (f) => /\.json$/i.test(f.name) && !/\.importado\.json$/i.test(f.name),
        )

        for (const jsonFile of jsonFiles) {
          // Idempotência via "claim" atômico: tenta inserir ANTES de
          // processar. A constraint única de drive_json_file_id garante que
          // só uma execução consegue reivindicar o arquivo — uma consulta
          // SELECT antes do INSERT (jeito antigo) podia falhar sob
          // concorrência (várias pastas de dia em paralelo) e tratar um
          // arquivo já importado como novo, duplicando o conteúdo a cada
          // execução do cron sem deixar rastro (o INSERT seguinte batia na
          // mesma constraint e falhava calado).
          const { error: claimError } = await supabase.from('drive_imports').insert({
            client_id: client.id,
            drive_json_file_id: jsonFile.id,
            folder_name: dayFolder.name,
            status: 'processing',
          })
          if (claimError) {
            // Já existe um registro pra esse arquivo. Só pula de vez se ele
            // já foi importado ou pulado com sucesso — "error" (falha
            // transitória, ex: timeout do Supabase) e "processing" (execução
            // anterior travou no meio) continuam tentando de novo, senão o
            // arquivo fica perdido pra sempre na primeira falha de rede.
            const { data: existing } = await supabase
              .from('drive_imports')
              .select('status, reason, created_at')
              .eq('drive_json_file_id', jsonFile.id)
              .maybeSingle()
            if (!existing || existing.status === 'imported') continue
            if (existing.status === 'skipped') {
              // "Arquivo não encontrado na pasta" costuma ser só o vídeo que
              // ainda não terminou de subir (ou o nome no .json corrigido
              // depois): tenta de novo por alguns dias. Os outros motivos
              // (tipo inválido, legenda vazia) continuam pulados de vez.
              const retriable =
                /não encontrado na pasta/i.test(existing.reason ?? '') &&
                Date.now() - new Date(existing.created_at).getTime() < SKIP_RETRY_MS
              if (!retriable) continue
            }
            await supabase
              .from('drive_imports')
              .update({ status: 'processing', reason: null })
              .eq('drive_json_file_id', jsonFile.id)
          }

          let result: Awaited<ReturnType<typeof processJsonFile>>
          try {
            result = await processJsonFile(client, jsonFile, dayFiles, scheduledDate, supabase, autoApproveIds.has(client.id))
          } catch (e: any) {
            result = { status: 'error', reason: e.message }
          }

          await supabase
            .from('drive_imports')
            .update({
              status: result.status,
              reason: result.reason ?? null,
              content_id: result.contentId ?? null,
            })
            .eq('drive_json_file_id', jsonFile.id)

          entries.push({ client: client.name, folder: dayFolder.name, ...result })
        }
      }))
    } catch (e: any) {
      entries.push({ client: client.name, error: e.message })
    }
    return entries
  }

  const results = await Promise.all((clients ?? []).map(processClient))
  const summary = results.flat()

  return NextResponse.json({ ok: true, processed: summary })
}
