export interface Transferencia {
  id: number;
  data: string;
  valor: number;
  descricao: string;
  id_conciliacao: number | null;
}

export interface Pagamento {
  order_id: number;
  lawyer_id?: number;
  nome: string;
  valor: number;
  id_conciliacao: number | null;
}

export interface ResultadoConciliacao {
  transferencia: Transferencia;
  situacao: 'ok' | 'revisao';
  motivo: string;
  advogadoNome: string | null;
  custas: Pagamento[];
}

export type PendentesPorAdvogado = Record<string, Pagamento[]>;
