import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Users, Clock, CalendarCheck, AlertTriangle } from 'lucide-react'

export default async function DashboardPage() {
  const supabase = await createClient()

  const [
    { count: totalClients },
    { count: pendingApprovals },
    { count: scheduledThisWeek },
    { data: nextContents },
    { data: firstClient },
    { data: driveIssues },
    { data: publishIssues },
    { data: pausedClients },
  ] = await Promise.all([
    supabase.from('clients').select('*', { count: 'exact', head: true }).eq('status', 'ativo'),
    supabase.from('contents').select('*', { count: 'exact', head: true }).eq('status', 'pending_my_approval'),
    supabase.from('contents').select('*', { count: 'exact', head: true })
      .in('status', ['approved_by_me', 'approved_by_client'])
      .gte('scheduled_date', new Date().toISOString().split('T')[0])
      .lte('scheduled_date', new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0]),
    supabase.from('contents')
      .select('id, title, type, status, scheduled_date, clients(name)')
      .eq('status', 'pending_my_approval')
      .order('scheduled_date', { ascending: true })
      .limit(5),
    supabase.from('clients')
      .select('id')
      .eq('status', 'ativo')
      .order('name')
      .limit(1)
      .single(),
    supabase.from('drive_imports')
      .select('id, folder_name, status, reason, created_at, clients(name)')
      .in('status', ['skipped', 'error'])
      .order('created_at', { ascending: false })
      .limit(10),
    // "published" não significa que saiu em todas as redes — o status vira
    // published mesmo com falha parcial. Sem esse card, a única forma de
    // notar era o cliente reclamar que o post não apareceu no Instagram/Facebook.
    supabase.from('contents')
      .select('id, client_id, title, type, scheduled_date, facebook_publish_error, instagram_publish_error, clients(name)')
      .eq('status', 'published')
      .or('facebook_publish_error.not.is.null,instagram_publish_error.not.is.null')
      .order('scheduled_date', { ascending: false })
      .limit(10),
    supabase.from('clients').select('id, name').eq('status', 'pausado').order('name'),
  ])

  const metrics = [
    {
      label: 'Clientes ativos',
      value: totalClients ?? 0,
      icon: Users,
      gradient: 'from-blue-500/20 to-blue-600/10',
      iconColor: '#2B80FF',
      border: 'rgba(43,128,255,0.25)',
    },
    {
      label: 'Aguardando aprovação',
      value: pendingApprovals ?? 0,
      icon: Clock,
      gradient: 'from-amber-500/20 to-amber-600/10',
      iconColor: '#f59e0b',
      border: 'rgba(245,158,11,0.25)',
    },
    {
      label: 'Agendados esta semana',
      value: scheduledThisWeek ?? 0,
      icon: CalendarCheck,
      gradient: 'from-emerald-500/20 to-emerald-600/10',
      iconColor: '#34d399',
      border: 'rgba(52,211,153,0.25)',
    },
  ]

  const typeLabel: Record<string, string> = {
    reel: 'Reel', carrossel: 'Carrossel', imagem: 'Imagem', story: 'Story'
  }

  const calendarHref = firstClient
    ? `/clients/${firstClient.id}/calendar`
    : '/clients'

  const quickActions = [
    { label: 'Novo cliente', href: '/clients/new' },
    { label: 'Ver clientes', href: '/clients' },
    { label: 'Ver calendário', href: calendarHref },
  ]

  return (
    <div className="space-y-8">
      {/* Título */}
      <div>
        <h1 className="text-2xl font-extrabold text-white">Dashboard</h1>
        <p className="text-slate-500 text-sm mt-1">Visão geral da agência</p>
      </div>

      {/* Cards de métricas */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {metrics.map(({ label, value, icon: Icon, iconColor, border }) => (
          <div
            key={label}
            className="rounded-lg p-5 flex items-start justify-between"
            style={{ backgroundColor: '#131b2e', border: `1px solid ${border}` }}
          >
            <div>
              <p className="text-sm text-slate-500">{label}</p>
              <p className="text-3xl font-extrabold text-white mt-1">{value}</p>
            </div>
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: `${iconColor}20` }}
            >
              <Icon className="h-4.5 w-4.5" style={{ color: iconColor, width: 18, height: 18 }} />
            </div>
          </div>
        ))}
      </div>

      {/* Atalhos rápidos */}
      <div
        className="rounded-lg p-5"
        style={{ backgroundColor: '#131b2e', border: '1px solid rgba(255,255,255,0.08)' }}
      >
        <h2 className="text-sm font-semibold text-white mb-4">Atalhos rápidos</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {quickActions.map(({ label, href }) => (
            <Link
              key={label}
              href={href}
              className="px-3 py-2.5 text-sm text-slate-500 hover:text-white transition-colors text-center rounded-lg lumina-quick-action"
            >
              {label}
            </Link>
          ))}
        </div>
      </div>

      {/* Importações do Drive puladas ou com erro */}
      {!!driveIssues?.length && (
        <div
          className="rounded-lg p-5"
          style={{ backgroundColor: '#131b2e', border: '1px solid rgba(245,158,11,0.3)' }}
        >
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="h-4 w-4" style={{ color: '#f59e0b' }} />
            <h2 className="text-sm font-semibold text-white">Importações pendentes do Drive</h2>
          </div>
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
            {driveIssues.map((d: any) => (
              <div
                key={d.id}
                className="flex items-center justify-between py-3"
                style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}
              >
                <div>
                  <p className="text-sm text-white font-medium">
                    {(d.clients as any)?.name} · pasta {d.folder_name}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">{d.reason}</p>
                </div>
                <span
                  className="text-xs px-2.5 py-1 rounded-full font-medium shrink-0 ml-3"
                  style={{
                    backgroundColor: d.status === 'error' ? 'rgba(239,68,68,0.12)' : 'rgba(245,158,11,0.12)',
                    color: d.status === 'error' ? '#ef4444' : '#f59e0b',
                    border: `1px solid ${d.status === 'error' ? 'rgba(239,68,68,0.25)' : 'rgba(245,158,11,0.25)'}`,
                  }}
                >
                  {d.status === 'error' ? 'Erro' : 'Pulado'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Publicações com falha parcial (saiu em uma rede, não na outra) */}
      {!!pausedClients?.length && (
        <div
          className="rounded-lg p-5"
          style={{ backgroundColor: '#131b2e', border: '1px solid rgba(245,158,11,0.4)' }}
        >
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="h-4 w-4" style={{ color: '#f59e0b' }} />
            <h2 className="text-sm font-semibold text-white">Clientes pausados — nada é publicado automaticamente</h2>
          </div>
          <p className="text-xs text-slate-400 mb-3">
            Se o Instagram ou o Facebook restringir a conta, o sistema pausa o cliente sozinho. Confira a conta na rede e
            reative em Clientes → Status. Os posts aprovados ficam esperando.
          </p>
          <div className="flex flex-wrap gap-2">
            {pausedClients.map((c: any) => (
              <Link
                key={c.id}
                href={`/clients/${c.id}`}
                className="rounded-full px-3 py-1 text-xs font-medium text-amber-300 border border-amber-500/40 hover:bg-amber-500/10"
              >
                {c.name}
              </Link>
            ))}
          </div>
        </div>
      )}

      {!!publishIssues?.length && (
        <div
          className="rounded-lg p-5"
          style={{ backgroundColor: '#131b2e', border: '1px solid rgba(239,68,68,0.3)' }}
        >
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="h-4 w-4" style={{ color: '#ef4444' }} />
            <h2 className="text-sm font-semibold text-white">Publicações incompletas</h2>
          </div>
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
            {publishIssues.map((c: any) => (
              <Link
                key={c.id}
                href={`/clients/${c.client_id}/content/${c.id}`}
                className="flex items-center justify-between py-3 hover:bg-white/[0.02] transition-colors -mx-1 px-1 rounded"
                style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}
              >
                <div>
                  <p className="text-sm text-white font-medium">
                    {(c.clients as any)?.name} · {c.title}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {c.facebook_publish_error && `Facebook: ${c.facebook_publish_error}`}
                    {c.facebook_publish_error && c.instagram_publish_error && ' · '}
                    {c.instagram_publish_error && `Instagram: ${c.instagram_publish_error}`}
                  </p>
                </div>
                <span
                  className="text-xs px-2.5 py-1 rounded-full font-medium shrink-0 ml-3"
                  style={{ backgroundColor: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.25)' }}
                >
                  Revisar
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Próximos para aprovar */}
      <div
        className="rounded-lg p-5"
        style={{ backgroundColor: '#131b2e', border: '1px solid rgba(255,255,255,0.08)' }}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-white">Próximos conteúdos para aprovar</h2>
          <Link
            href="/approvals"
            className="text-xs font-medium transition-colors"
            style={{ color: '#2B80FF' }}
          >
            Ver todos →
          </Link>
        </div>

        {!nextContents?.length ? (
          <div className="flex flex-col items-center justify-center py-10 text-slate-600">
            <Clock className="h-7 w-7 mb-2" />
            <p className="text-sm">Nenhum conteúdo pendente</p>
          </div>
        ) : (
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
            {nextContents.map((c: any) => (
              <div
                key={c.id}
                className="flex items-center justify-between py-3"
                style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}
              >
                <div>
                  <p className="text-sm text-white font-medium">{c.title}</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {(c.clients as any)?.name} · {typeLabel[c.type] ?? c.type}
                    {c.scheduled_date ? ` · ${new Date(c.scheduled_date).toLocaleDateString('pt-BR')}` : ''}
                  </p>
                </div>
                <span
                  className="text-xs px-2.5 py-1 rounded-full font-medium"
                  style={{
                    backgroundColor: 'rgba(245,158,11,0.12)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245,158,11,0.25)',
                  }}
                >
                  Pendente
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
