import { useState } from 'react';
import { apiFetch } from './api';
import { calcularConciliacao } from './reconciliation';
import type { Pagamento, PendentesPorAdvogado, ResultadoConciliacao, Transferencia } from './types';

const URL_PADRAO = 'https://desafio-conciliacao-67507865833.southamerica-east1.run.app';

function formatBRL(valor: number): string {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

type StatusConexao = 'idle' | 'loading' | 'online' | 'error';

export default function App() {
  const [baseUrl, setBaseUrl] = useState(URL_PADRAO);
  const [token, setToken] = useState('grupo1');
  const [status, setStatus] = useState<StatusConexao>('idle');

  const [transferencias, setTransferencias] = useState<Transferencia[]>([]);
  const [pendentesPorAdvogado, setPendentesPorAdvogado] = useState<PendentesPorAdvogado>({});
  const [totalPendentes, setTotalPendentes] = useState(0);

  const [resultados, setResultados] = useState<ResultadoConciliacao[] | null>(null);
  const [enviados, setEnviados] = useState<Set<number>>(new Set());

  const [loadingLoad, setLoadingLoad] = useState(false);
  const [loadingConfirm, setLoadingConfirm] = useState(false);

  const [logs, setLogs] = useState<string[]>(['Pronto. Preencha o token e clique em "Carregar dados".']);

  const [testeRota, setTesteRota] = useState('/extrato');
  const [testeResposta, setTesteResposta] = useState<string | null>(null);
  const [loadingTeste, setLoadingTeste] = useState(false);

  function addLog(msg: string) {
    const time = new Date().toLocaleTimeString('pt-BR');
    setLogs((l) => [...l, `[${time}] ${msg}`]);
  }

  async function carregarDados() {
    setLoadingLoad(true);
    setStatus('loading');
    setResultados(null);
    addLog('Buscando /extrato e /pagamentos...');

    try {
      const [extratoResp, pagamentosResp] = await Promise.all([
        apiFetch<{ dados: Transferencia[] }>(baseUrl, token, '/extrato', {}, (t, ms) =>
          addLog(`429 em /extrato — tentando de novo em ${ms}ms (tentativa ${t})`)
        ),
        apiFetch<{ dados: Pagamento[] }>(baseUrl, token, '/pagamentos?situacao=pendente', {}, (t, ms) =>
          addLog(`429 em /pagamentos — tentando de novo em ${ms}ms (tentativa ${t})`)
        ),
      ]);

      const extrato = extratoResp.dados ?? [];
      const pagamentos = pagamentosResp.dados ?? [];

      const transferenciasReais = extrato.filter(
        (t) => t.descricao === 'Pedido de transferência pix' && !t.id_conciliacao
      );

      const agrupado: PendentesPorAdvogado = {};
      let pendentesCount = 0;
      let semIdentificador = 0;
      for (const p of pagamentos) {
        if (p.id_conciliacao) continue;

        // preferimos o lawyer_id (mais confiável), mas nem todo registro tem
        // esse campo nesse conjunto de dados — nesse caso caímos pro nome.
        // Só descartamos se não tiver NENHUM dos dois pra identificar o dono.
        const temLawyerId = p.lawyer_id !== undefined && p.lawyer_id !== null;
        const temNome = typeof p.nome === 'string' && p.nome.trim().length > 0;

        if (!temLawyerId && !temNome) {
          semIdentificador += 1;
          continue;
        }

        const chave = temLawyerId ? `id:${p.lawyer_id}` : `nome:${p.nome}`;
        agrupado[chave] ??= [];
        agrupado[chave].push(p);
        pendentesCount += 1;
      }

      setTransferencias(transferenciasReais);
      setPendentesPorAdvogado(agrupado);
      setTotalPendentes(pendentesCount);
      setEnviados(new Set());
      setStatus('online');
      addLog(
        `Carregado: ${transferenciasReais.length} transferências, ${Object.keys(agrupado).length} advogados com pendências.`
      );
      if (semIdentificador > 0) {
        addLog(
          `Atenção: ${semIdentificador} custa(s) pendente(s) vieram sem lawyer_id e sem nome, e foram excluídas (impossível identificar o advogado).`
        );
      }
    } catch (err) {
      setStatus('error');
      addLog(`Erro ao carregar dados: ${(err as Error).message}`);
    } finally {
      setLoadingLoad(false);
    }
  }

  async function testarGet(rota: string) {
    setTesteRota(rota);
    setLoadingTeste(true);
    setTesteResposta(null);
    addLog(`Testando GET ${rota}...`);

    try {
      const resp = await apiFetch<unknown>(baseUrl, token, rota, {}, (t, ms) =>
        addLog(`429 em ${rota} — tentando de novo em ${ms}ms (tentativa ${t})`)
      );
      setTesteResposta(JSON.stringify(resp, null, 2));

      const dados = (resp as { dados?: unknown[] })?.dados;
      if (Array.isArray(dados)) {
        addLog(`GET ${rota} respondeu com ${dados.length} itens em "dados".`);
      } else {
        addLog(`GET ${rota} respondeu com sucesso (resposta não tem array "dados").`);
      }
    } catch (err) {
      setTesteResposta(`Erro: ${(err as Error).message}`);
      addLog(`Erro no GET ${rota}: ${(err as Error).message}`);
    } finally {
      setLoadingTeste(false);
    }
  }

  const [loadingCalcular, setLoadingCalcular] = useState(false);
  const [progressoCalculo, setProgressoCalculo] = useState<{ feitos: number; total: number } | null>(null);

  async function calcular() {
    setLoadingCalcular(true);
    setProgressoCalculo(null);
    addLog('Calculando conciliação (simulação local, nada é enviado ainda)...');

    const r = await calcularConciliacao(transferencias, pendentesPorAdvogado, (feitos, total) =>
      setProgressoCalculo({ feitos, total })
    );

    setResultados(r);
    setLoadingCalcular(false);
    setProgressoCalculo(null);
    const okCount = r.filter((x) => x.situacao === 'ok').length;
    const revisaoCount = r.length - okCount;
    addLog(`Simulação: ${okCount} prontas, ${revisaoCount} para revisão manual.`);
  }

  async function confirmarEEnviar() {
    if (!resultados) return;
    const pendentesDeEnvio = resultados.filter((r) => r.situacao === 'ok');
    if (pendentesDeEnvio.length === 0) {
      addLog('Nada pronto para conciliar.');
      return;
    }

    const confirmado = window.confirm(
      `Vai enviar ${pendentesDeEnvio.length} conciliações para a API (POST /conciliar). Confirma?`
    );
    if (!confirmado) return;

    setLoadingConfirm(true);
    const novosEnviados = new Set(enviados);

    for (const r of pendentesDeEnvio) {
      try {
        await apiFetch(baseUrl, token, '/conciliar', {
          method: 'POST',
          body: JSON.stringify({
            id_extrato: r.transferencia.id,
            ids_pagamento: r.custas.map((c) => c.order_id),
          }),
        });
        addLog(
          `Conciliado: extrato ${r.transferencia.id} <-> custas [${r.custas.map((c) => c.order_id).join(', ')}]`
        );
        novosEnviados.add(r.transferencia.id);
        setEnviados(new Set(novosEnviados));
      } catch (err) {
        addLog(`Falha ao conciliar extrato ${r.transferencia.id}: ${(err as Error).message}`);
      }
    }

    setLoadingConfirm(false);
    addLog('Envio concluído.');
  }

  async function resetarApi() {
    const confirmado = window.confirm(
      'Isso vai chamar POST /reset e apagar toda conciliação já feita na API. Confirma?'
    );
    if (!confirmado) return;

    try {
      await apiFetch(baseUrl, token, '/reset', { method: 'POST', body: '{}' });
      addLog('API resetada.');
      setTransferencias([]);
      setPendentesPorAdvogado({});
      setTotalPendentes(0);
      setResultados(null);
      setEnviados(new Set());
      setStatus('idle');
    } catch (err) {
      addLog(`Erro ao resetar: ${(err as Error).message}`);
    }
  }

  const ok = resultados?.filter((r) => r.situacao === 'ok').length ?? 0;
  const revisao = resultados ? resultados.length - ok : 0;

  // agrupa por advogado só as conciliações que já foram de fato confirmadas
  // na API — isso é o que o desafio pede pra "entregar": quem recebeu o quê
  const resumoPorAdvogado = (resultados ?? [])
    .filter((r) => r.situacao === 'ok' && enviados.has(r.transferencia.id))
    .reduce<Record<string, { totalRecebido: number; itens: ResultadoConciliacao[] }>>((acc, r) => {
      const nome = r.advogadoNome ?? '—';
      acc[nome] ??= { totalRecebido: 0, itens: [] };
      acc[nome].totalRecebido += Math.abs(r.transferencia.valor);
      acc[nome].itens.push(r);
      return acc;
    }, {});

  const statusLabel: Record<StatusConexao, string> = {
    idle: 'não conectado',
    loading: 'carregando...',
    online: 'conectado',
    error: 'erro de conexão',
  };
  const statusDot: Record<StatusConexao, string> = {
    idle: 'bg-gray-300',
    loading: 'bg-amber-400',
    online: 'bg-green-500',
    error: 'bg-red-500',
  };

  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between px-8 py-5 bg-surface border-b border-border">
        <div className="flex items-center gap-3.5">
          <span className="w-10 h-10 rounded-full bg-accent text-white flex items-center justify-center font-bold">
            R
          </span>
          <div>
            <h1 className="text-lg font-semibold m-0">Conciliação de custas</h1>
            <p className="text-sm text-muted m-0">Casa transferências PIX com as custas pendentes de cada advogado</p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm text-muted border border-border px-3 py-1.5 rounded-full">
          <span className={`w-2 h-2 rounded-full ${statusDot[status]}`} />
          {statusLabel[status]}
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-8 py-6 pb-16 flex flex-col gap-5">
        <section className="bg-surface border border-border rounded-xl p-6">
          <h2 className="text-base font-semibold mb-4">1. Conexão</h2>
          <div className="flex flex-wrap gap-4 mb-4">
            <label className="flex-1 min-w-[220px] flex flex-col gap-1.5 text-xs text-muted">
              URL base
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="font-mono text-sm px-2.5 py-2 border border-border rounded-md bg-[#fbfaf8] text-ink focus:outline focus:outline-2 focus:outline-accent"
              />
            </label>
            <label className="flex-1 min-w-[220px] flex flex-col gap-1.5 text-xs text-muted">
              Token
              <input
                type="text"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="grupo1"
                className="font-mono text-sm px-2.5 py-2 border border-border rounded-md bg-[#fbfaf8] text-ink focus:outline focus:outline-2 focus:outline-accent"
              />
            </label>
          </div>
          <div className="flex gap-2.5 flex-wrap">
            <button
              onClick={resetarApi}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg border border-border bg-transparent hover:bg-[#f1efe9]"
            >
              Reset (POST /reset)
            </button>
            <button
              onClick={carregarDados}
              disabled={loadingLoad}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg bg-accent text-white hover:bg-accent-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loadingLoad ? 'Carregando...' : 'Carregar dados'}
            </button>
          </div>
        </section>

        <section className="bg-surface border border-border rounded-xl p-6">
          <h2 className="text-base font-semibold mb-1">Testar GETs</h2>
          <p className="text-xs text-muted mb-4">
            Chama uma rota isolada e mostra o JSON bruto, sem passar pela lógica de conciliação.
          </p>
          <div className="flex gap-2.5 flex-wrap mb-4">
            <button
              onClick={() => testarGet('/extrato')}
              disabled={loadingTeste}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg border border-border bg-transparent hover:bg-[#f1efe9] disabled:opacity-50"
            >
              GET /extrato
            </button>
            <button
              onClick={() => testarGet('/pagamentos?situacao=pendente')}
              disabled={loadingTeste}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg border border-border bg-transparent hover:bg-[#f1efe9] disabled:opacity-50"
            >
              GET /pagamentos?situacao=pendente
            </button>
            <button
              onClick={() => testarGet('/pagamentos')}
              disabled={loadingTeste}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg border border-border bg-transparent hover:bg-[#f1efe9] disabled:opacity-50"
            >
              GET /pagamentos (tudo)
            </button>
          </div>
          {loadingTeste && <p className="text-sm text-muted mb-2">Chamando {testeRota}...</p>}
          {testeResposta && (
            <pre className="font-mono text-xs bg-[#1c1b19] text-[#d8d4c8] rounded-lg px-4 py-3.5 max-h-96 overflow-y-auto whitespace-pre-wrap m-0">
              {testeResposta}
            </pre>
          )}
        </section>

        {status === 'online' && (
          <section className="bg-surface border border-border rounded-xl p-6">
            <h2 className="text-base font-semibold mb-4">2. Dados carregados</h2>
            <div className="flex gap-3 flex-wrap mb-4">
              <Stat label="transferências PIX (reais)" value={transferencias.length} />
              <Stat label="custas pendentes" value={totalPendentes} />
              <Stat label="advogados com pendências" value={Object.keys(pendentesPorAdvogado).length} />
            </div>
            <button
              onClick={calcular}
              disabled={loadingCalcular}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg bg-accent text-white hover:bg-accent-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loadingCalcular
                ? `Calculando... ${progressoCalculo ? `(${progressoCalculo.feitos}/${progressoCalculo.total})` : ''}`
                : 'Calcular conciliação (simulação)'}
            </button>
          </section>
        )}

        {resultados && (
          <section className="bg-surface border border-border rounded-xl p-6">
            <h2 className="text-base font-semibold mb-4">3. Resultado da simulação</h2>
            <div className="flex gap-3 flex-wrap mb-4">
              <Stat label="prontas para conciliar" value={ok} tone="ok" />
              <Stat label="para revisão manual" value={revisao} tone="warn" />
            </div>

            <div className="overflow-x-auto mb-4">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr>
                    {['id extrato', 'data', 'valor', 'advogado', 'custas casadas', 'situação'].map((h) => (
                      <th key={h} className="text-left px-2.5 py-2 border-b border-border text-xs text-muted font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {resultados.map((r) => (
                    <tr key={r.transferencia.id}>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">{r.transferencia.id}</td>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">{r.transferencia.data}</td>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">
                        {formatBRL(Math.abs(r.transferencia.valor))}
                      </td>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">
                        {r.advogadoNome ?? '—'}
                      </td>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">
                        {r.custas.length ? r.custas.map((c) => c.order_id).join(', ') : '—'}
                      </td>
                      <td className="px-2.5 py-2 border-b border-border whitespace-nowrap">
                        {enviados.has(r.transferencia.id) ? (
                          <Badge tone="sent">enviado</Badge>
                        ) : r.situacao === 'ok' ? (
                          <Badge tone="ok">pronta</Badge>
                        ) : (
                          <Badge tone="warn" title={r.motivo}>
                            revisão
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <button
              onClick={confirmarEEnviar}
              disabled={loadingConfirm}
              className="text-sm font-semibold px-4 py-2.5 rounded-lg bg-accent text-white hover:bg-accent-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loadingConfirm ? 'Enviando...' : 'Confirmar e enviar (POST /conciliar)'}
            </button>
          </section>
        )}

        {Object.keys(resumoPorAdvogado).length > 0 && (
          <section className="bg-surface border border-border rounded-xl p-6">
            <h2 className="text-base font-semibold mb-1">4. Resumo por advogado</h2>
            <p className="text-xs text-muted mb-4">
              Só as conciliações já confirmadas na API — {Object.keys(resumoPorAdvogado).length} advogado(s),{' '}
              {Object.values(resumoPorAdvogado).reduce((acc, a) => acc + a.itens.length, 0)} transferência(s).
            </p>
            <div className="flex flex-col gap-3">
              {Object.entries(resumoPorAdvogado).map(([nome, dados]) => (
                <div key={nome} className="border border-border rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 bg-[#fbfaf8]">
                    <span className="text-sm font-semibold">{nome}</span>
                    <span className="text-sm text-muted">
                      {dados.itens.length} transferência(s) · {formatBRL(dados.totalRecebido)} total
                    </span>
                  </div>
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr>
                        {['id extrato', 'data', 'valor', 'custas casadas'].map((h) => (
                          <th
                            key={h}
                            className="text-left px-4 py-1.5 border-b border-border text-xs text-muted font-semibold"
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {dados.itens.map((r) => (
                        <tr key={r.transferencia.id}>
                          <td className="px-4 py-1.5 border-b border-border whitespace-nowrap">{r.transferencia.id}</td>
                          <td className="px-4 py-1.5 border-b border-border whitespace-nowrap">{r.transferencia.data}</td>
                          <td className="px-4 py-1.5 border-b border-border whitespace-nowrap">
                            {formatBRL(Math.abs(r.transferencia.valor))}
                          </td>
                          <td className="px-4 py-1.5 border-b border-border whitespace-nowrap">
                            {r.custas.map((c) => c.order_id).join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="bg-surface border border-border rounded-xl p-6">
          <h2 className="text-base font-semibold mb-4">Log</h2>
          <pre className="font-mono text-xs bg-[#1c1b19] text-[#d8d4c8] rounded-lg px-4 py-3.5 max-h-64 overflow-y-auto whitespace-pre-wrap m-0">
            {logs.join('\n')}
          </pre>
        </section>
      </main>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'ok' | 'warn' }) {
  const toneClasses =
    tone === 'ok'
      ? 'bg-[#e9f3ea]'
      : tone === 'warn'
      ? 'bg-[#fbeee0]'
      : 'bg-[#fbfaf8]';
  const valueClasses = tone === 'ok' ? 'text-[#1f6b34]' : tone === 'warn' ? 'text-[#9a5310]' : 'text-ink';

  return (
    <div className={`flex-1 min-w-[160px] border border-border rounded-lg px-4 py-3.5 ${toneClasses}`}>
      <span className={`block text-2xl font-bold ${valueClasses}`}>{value}</span>
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}

function Badge({ tone, title, children }: { tone: 'ok' | 'warn' | 'sent'; title?: string; children: React.ReactNode }) {
  const classes =
    tone === 'ok'
      ? 'bg-[#e9f3ea] text-[#1f6b34]'
      : tone === 'warn'
      ? 'bg-[#fbeee0] text-[#9a5310]'
      : 'bg-[#e3e8f5] text-[#2c4a9c]';
  return (
    <span title={title} className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${classes}`}>
      {children}
    </span>
  );
}
