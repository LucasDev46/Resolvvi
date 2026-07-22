import type { Pagamento, PendentesPorAdvogado, ResultadoConciliacao, Transferencia } from './types';

// Converte pra centavos de forma defensiva: tolera valor vindo como string
// (ex: "92.55"), e detecta valores inválidos (NaN, undefined, texto que não
// é número) retornando NaN em vez de quebrar a conta silenciosamente.
export function centavos(valor: unknown): number {
  const num = typeof valor === 'number' ? valor : Number(valor);
  if (!Number.isFinite(num)) return NaN;
  return Math.round(Math.abs(num) * 100);
}

// Trava de custo: o tempo do subset-sum é proporcional a itens × alvo (em
// centavos). Acima desse produto, a conta ficaria pesada demais pra rodar
// com segurança no navegador — desiste e manda pra revisão manual em vez
// de arriscar travar a aba.
const CUSTO_MAXIMO = 3_000_000_000;

export function encontrarSubconjunto(itens: Pagamento[], alvoCentavos: number): Pagamento[] | null {
  if (itens.length === 0 || alvoCentavos <= 0) return null;

  const candidatos = itens.filter((it) => centavos(it.valor) <= alvoCentavos);
  if (candidatos.length === 0) return null;

  if (candidatos.length * alvoCentavos > CUSTO_MAXIMO) {
    return null; // custo estimado alto demais — vai pra revisão manual
  }

  // processa do maior valor pro menor: tende a fechar o alvo usando MENOS
  // itens (poucos itens grandes, em vez de dezenas de itens pequenos) —
  // isso importa porque vamos rejeitar soluções que usem itens demais (ver abaixo)
  const ordenados = [...candidatos].sort((a, b) => centavos(b.valor) - centavos(a.valor));

  // reachable[s] = 1 se dá pra formar a soma `s` com algum subconjunto testado até agora
  const reachable = new Uint8Array(alvoCentavos + 1);
  // viaItem[s] = índice do item (em `ordenados`) que completou a soma `s` pela primeira vez
  const viaItem = new Int32Array(alvoCentavos + 1).fill(-1);
  reachable[0] = 1;

  for (let i = 0; i < ordenados.length; i++) {
    const valorItem = centavos(ordenados[i].valor);
    // percorre de trás pra frente pra não reusar o mesmo item duas vezes na mesma passada
    for (let s = alvoCentavos; s >= valorItem; s--) {
      if (reachable[s - valorItem] === 1 && reachable[s] === 0) {
        reachable[s] = 1;
        viaItem[s] = i;
      }
    }
    if (reachable[alvoCentavos] === 1) break; // já achou, não precisa continuar
  }

  if (reachable[alvoCentavos] === 0) return null;

  // reconstrói quais itens formaram a soma alvo, andando pra trás
  const usados: Pagamento[] = [];
  let s = alvoCentavos;
  while (s > 0) {
    const i = viaItem[s];
    if (i === -1) return null; // não deveria acontecer, mas evita loop infinito
    usados.push(ordenados[i]);
    s -= centavos(ordenados[i].valor);
  }

  // Trava de confiança: um match que precisa de MUITOS itens dentro de um
  // pool grande não é evidência confiável — com centenas de custas
  // pendentes, é estatisticamente quase garantido achar ALGUMA combinação
  // grande que soma qualquer valor, por pura coincidência. Rejeitamos esses
  // "matches" ruidosos em vez de aceitar; a transferência vai pra revisão.
  const LIMITE_ITENS_CONFIAVEL = 30;
  if (usados.length > LIMITE_ITENS_CONFIAVEL) {
    return null;
  }

  return usados;
}

interface CandidatoAdvogado {
  lawyerId: string;
  custas: Pagamento[];
  tipo: 'lote completo' | 'subconjunto';
}

function encontrarAdvogadoDaTransferencia(
  transferencia: Transferencia,
  pendentesPorAdvogado: PendentesPorAdvogado
): { match: CandidatoAdvogado | null; ambiguo: boolean } {
  const alvoCentavos = centavos(transferencia.valor);
  const candidatos: CandidatoAdvogado[] = [];

  for (const [lawyerId, pendentes] of Object.entries(pendentesPorAdvogado)) {
    if (pendentes.length === 0) continue;

    const somaTotal = pendentes.reduce((acc, p) => acc + centavos(p.valor), 0);

    // se a soma de tudo que esse advogado tem pendente já é menor que o
    // valor da transferência, nenhum subconjunto dele vai bater — pula
    // sem nem tentar o subset-sum
    if (somaTotal < alvoCentavos) continue;

    if (somaTotal === alvoCentavos) {
      candidatos.push({ lawyerId, custas: pendentes, tipo: 'lote completo' });
      continue;
    }

    // diagnóstico: se chegou pertinho mas não bateu exato, vale saber —
    // pode ser sujeira de precisão nos dados de origem, não um "quase certo"
    // que devemos aceitar
    if (Math.abs(somaTotal - alvoCentavos) <= 5) {
      console.warn(
        `[conciliação] advogado "${lawyerId}" ficou a ${somaTotal - alvoCentavos} centavos da transferência ` +
          `(soma: ${somaTotal}, alvo: ${alvoCentavos}) — não conciliado por diferença, mesmo que pequena.`
      );
    }

    const subconjunto = encontrarSubconjunto(pendentes, alvoCentavos);
    if (subconjunto) {
      candidatos.push({ lawyerId, custas: subconjunto, tipo: 'subconjunto' });
    }
  }

  // Um "lote completo" (toda a pendência do advogado fecha exata) é uma
  // evidência muito mais forte do que um "subconjunto" batendo por
  // coincidência — o que acontece de verdade quando um advogado tem
  // centenas de custas pendentes: estatisticamente, é bem possível achar
  // ALGUMA combinação aleatória dentro desse grupo grande que também soma
  // o valor certo, mesmo sem relação nenhuma com a transferência.
  // Por isso, se existir 1 candidato de lote completo, ele decide sozinho —
  // outros candidatos de subconjunto no meio não contam como ambiguidade.
  const lotesCompletos = candidatos.filter((c) => c.tipo === 'lote completo');
  if (lotesCompletos.length === 1) {
    return { match: lotesCompletos[0], ambiguo: false };
  }
  if (lotesCompletos.length > 1) {
    // dois advogados diferentes com lote completo batendo no mesmo valor —
    // isso sim é ambiguidade real, não dá pra decidir sozinho
    return { match: lotesCompletos[0], ambiguo: true };
  }

  // nenhum lote completo: só sobrou candidato(s) de subconjunto
  if (candidatos.length === 1) return { match: candidatos[0], ambiguo: false };
  if (candidatos.length > 1) return { match: candidatos[0], ambiguo: true };
  return { match: null, ambiguo: false };
}

function esperarProximoFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Roda a simulação completa: para cada transferência, tenta achar o advogado
// dono dela e o subconjunto de custas que ela quitou. Remove as custas usadas
// do "pool" a cada passo, pra uma custa nunca ser reaproveitada duas vezes.
// É assíncrona de propósito: "solta" o event loop entre cada transferência
// pra aba não travar mesmo quando uma conta grande demora alguns segundos.
export async function calcularConciliacao(
  transferencias: Transferencia[],
  pendentesPorAdvogadoOriginal: PendentesPorAdvogado,
  onProgresso?: (feitos: number, total: number) => void
): Promise<ResultadoConciliacao[]> {
  const working: PendentesPorAdvogado = {};
  for (const [id, itens] of Object.entries(pendentesPorAdvogadoOriginal)) {
    working[id] = [...itens];
  }

  const resultados: ResultadoConciliacao[] = [];

  for (let idx = 0; idx < transferencias.length; idx++) {
    const transferencia = transferencias[idx];
    const { match, ambiguo } = encontrarAdvogadoDaTransferencia(transferencia, working);

    if (!match || ambiguo) {
      resultados.push({
        transferencia,
        situacao: 'revisao',
        motivo: ambiguo ? 'mais de um advogado bate com o valor' : 'nenhuma combinação encontrada',
        advogadoNome: null,
        custas: [],
      });
    } else {
      const idsUsados = new Set(match.custas.map((c) => c.order_id));
      working[match.lawyerId] = working[match.lawyerId].filter((c) => !idsUsados.has(c.order_id));

      resultados.push({
        transferencia,
        situacao: 'ok',
        motivo: match.tipo,
        advogadoNome: match.custas[0]?.nome ?? match.lawyerId,
        custas: match.custas,
      });
    }

    onProgresso?.(idx + 1, transferencias.length);
    await esperarProximoFrame();
  }

  return resultados;
}
