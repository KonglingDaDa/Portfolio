import type * as DTO from './types';

const prefix = '/api/v1';

export class APIRequestError extends Error {
  readonly status: number;
  readonly code: DTO.ErrorCode | 'INVALID_RESPONSE';

  constructor(status: number, code: APIRequestError['code'], message: string) {
    super(message);
    this.name = 'APIRequestError';
    this.status = status;
    this.code = code;
  }
}

function isErrorResponse(value: unknown): value is DTO.ErrorResponse {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value;
  return typeof error === 'object' && error !== null &&
    'code' in error && typeof error.code === 'string' &&
    'message' in error && typeof error.message === 'string';
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Mode = 'json' | 'blob' | 'void';

type Query = DTO.HistoryFilter | DTO.AnalyticsFilter | DTO.LastRFilter | DTO.CalendarFilter | DTO.CrossMatrixFilter | DTO.BreakdownFilter | DTO.StockActivityFilter | DTO.HoldingFilter | DTO.StockFilter | DTO.StockQuoteFilter | DTO.MemorySearchQuery | DTO.DayChatQuery | DTO.KlineQuery | DTO.KlineDeleteQuery | DTO.AgentContextPreviewQuery | DTO.AgentRunListQuery;

function withQuery(path: string, filter: Query) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      query.set(key, String(value));
    }
  }
  return query.size > 0 ? `${path}?${query}` : path;
}

function multipart(file: File) {
  const data = new FormData();
  data.set('file', file);
  return data;
}

function segment(value: string) {
  if (value === '' || value === '.' || value === '..') throw new TypeError('Invalid API path segment');
  return encodeURIComponent(value);
}

async function request<T>(method: Method, path: string, body: unknown, signal: AbortSignal | undefined, mode: Mode = 'json'): Promise<T> {
  const headers = new Headers({ Accept: mode === 'blob' ? 'application/zip, image/*, application/json' : 'application/json' });
  const options: RequestInit = { method, headers, redirect: 'error' };
  if (signal) options.signal = signal;
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`${prefix}${path}`, options);
  const contentType = response.headers.get('Content-Type')?.split(';', 1)[0]?.trim();
  if (!response.ok) {
    // Plain errors may be emitted by a dev proxy. Do not render its response body.
    const payload: unknown = contentType === 'application/json' ? await response.json().catch(() => null) : null;
    if (isErrorResponse(payload)) throw new APIRequestError(response.status, payload.error.code, payload.error.message);
    throw new APIRequestError(response.status, 'INVALID_RESPONSE', `API request failed (${response.status})`);
  }
  if (mode === 'void' && response.status === 204) return undefined as T;
  if (mode === 'blob' && (contentType === 'application/zip' || contentType?.startsWith('image/'))) return await response.blob() as T;
  if (mode !== 'json' || contentType !== 'application/json') {
    throw new APIRequestError(response.status, 'INVALID_RESPONSE', 'Unexpected API response type');
  }
  return await response.json() as T;
}

export function attachmentURL(id: string) { return `${prefix}/attachments/${segment(id)}`; }
export function dayDiagnosisStreamURL(workbookId: string, tradingDay: string) {
  return `${prefix}/ai/diagnose-day/stream?workbook_id=${encodeURIComponent(workbookId)}&trading_day=${encodeURIComponent(tradingDay)}`;
}
export function agentRunStreamURL(runId: string) {
  return `${prefix}/agent/runs/${segment(runId)}/stream`;
}
export function agentRunChatURL(runId: string) {
  return `${prefix}/agent/runs/${segment(runId)}/chat`;
}

export const api = {
  // health
  getHealth: (signal?: AbortSignal) => request<DTO.Health>('GET', '/health', undefined, signal),
  // settings
  listInstruments: (signal?: AbortSignal) => request<DTO.Instrument[]>('GET', '/settings/instruments', undefined, signal),
  createInstrument: (input: DTO.InstrumentInput, signal?: AbortSignal) => request<DTO.Instrument>('POST', '/settings/instruments', input, signal),
  updateInstrument: (symbol: string, input: DTO.InstrumentInput, signal?: AbortSignal) => request<DTO.Instrument>('PUT', `/settings/instruments/${segment(symbol)}`, input, signal),
  deleteInstrument: (symbol: string, signal?: AbortSignal) => request<void>('DELETE', `/settings/instruments/${segment(symbol)}`, undefined, signal, 'void'),
  getRedLines: (signal?: AbortSignal) => request<DTO.RedLines>('GET', '/settings/red-lines', undefined, signal),
  updateRedLines: (input: DTO.RedLines, signal?: AbortSignal) => request<DTO.RedLines>('PUT', '/settings/red-lines', input, signal),
  getTradingPlaybook: (signal?: AbortSignal) => request<DTO.TradingPlaybook>('GET', '/settings/trading-playbook', undefined, signal),
  updateTradingPlaybook: (input: DTO.TradingPlaybook, signal?: AbortSignal) => request<DTO.TradingPlaybook>('PUT', '/settings/trading-playbook', input, signal),
  getAppPrefs: (signal?: AbortSignal) => request<DTO.AppPrefs>('GET', '/settings/app-prefs', undefined, signal),
  updateAppPrefs: (input: DTO.AppPrefsPatch, signal?: AbortSignal) => request<DTO.AppPrefs>('PATCH', '/settings/app-prefs', input, signal),
  getStockPrefs: (signal?: AbortSignal) => request<DTO.StockPrefs>('GET', '/settings/stock-prefs', undefined, signal),
  updateStockPrefs: (input: DTO.StockPrefs, signal?: AbortSignal) => request<DTO.StockPrefs>('PUT', '/settings/stock-prefs', input, signal),
  listPatternCards: (signal?: AbortSignal) => request<DTO.PatternCard[]>('GET', '/settings/pattern-cards', undefined, signal),
  createPatternCard: (input: DTO.PatternCardInput, signal?: AbortSignal) => request<DTO.PatternCard>('POST', '/settings/pattern-cards', input, signal),
  updatePatternCard: (id: string, input: DTO.PatternCardInput, signal?: AbortSignal) => request<DTO.PatternCard>('PUT', `/settings/pattern-cards/${segment(id)}`, input, signal),
  deletePatternCard: (id: string, signal?: AbortSignal) => request<void>('DELETE', `/settings/pattern-cards/${segment(id)}`, undefined, signal, 'void'),
  getAIConfig: (signal?: AbortSignal) => request<DTO.AIConfig>('GET', '/settings/ai', undefined, signal),
  updateAIConfig: (input: DTO.AIConfigInput, signal?: AbortSignal) => request<DTO.AIConfig>('PUT', '/settings/ai', input, signal),
  testAIConfig: (signal?: AbortSignal) => request<DTO.AIConnectionResult>('POST', '/settings/ai/test', undefined, signal),
  testAITarget: (input: DTO.AIConnectionTestInput, signal?: AbortSignal) => request<DTO.AIConnectionResult>('POST', '/settings/ai/test', input, signal),
  getUpdateStatus: (signal?: AbortSignal) => request<DTO.UpdateStatus>('GET', '/settings/update', undefined, signal),
  updateUpdateConfig: (input: DTO.UpdateConfigInput, signal?: AbortSignal) => request<DTO.UpdateStatus>('PATCH', '/settings/update', input, signal),
  checkUpdate: (input: DTO.UpdateCheckRequest = {}, signal?: AbortSignal) => request<DTO.UpdateStatus>('POST', '/settings/update/check', input, signal),
  applyUpdate: (signal?: AbortSignal) => request<DTO.UpdateApplyResult>('POST', '/settings/update/apply', undefined, signal),
  dismissUpdateOutcome: (signal?: AbortSignal) => request<DTO.UpdateStatus>('POST', '/settings/update/dismiss-outcome', undefined, signal),
  downloadBackup: (signal?: AbortSignal) => request<Blob>('GET', '/settings/backup', undefined, signal, 'blob'),
  restoreBackup: (file: File, signal?: AbortSignal) => request<DTO.BackupRestoreResult>('POST', '/settings/backup/restore', multipart(file), signal),
  // attachments
  uploadAttachment: (file: File, signal?: AbortSignal) => request<DTO.Attachment>('POST', '/attachments', multipart(file), signal),
  getAttachment: (id: string, signal?: AbortSignal) => request<Blob>('GET', `/attachments/${segment(id)}`, undefined, signal, 'blob'),
  // ai
  translate: (input: DTO.TranslateRequest, signal?: AbortSignal) => request<DTO.TranslateResponse>('POST', '/ai/translate', input, signal),
  diagnoseDay: (input: DTO.DiagnoseDayRequest, signal?: AbortSignal) => request<DTO.DiagnoseDayResponse>('POST', '/ai/diagnose-day', input, signal),
  startDayDiagnosisAsync: (input: DTO.DiagnoseDayRequest, signal?: AbortSignal) => request<DTO.CancelDayDiagnosisResponse>('POST', '/ai/diagnose-day?async=1', input, signal),
  listDayDiagnosisJobs: (signal?: AbortSignal) => request<DTO.DayDiagnosisJob[]>('GET', '/ai/diagnose-day/jobs', undefined, signal),
  cancelDayDiagnosis: (input: DTO.CancelDayDiagnosisRequest, signal?: AbortSignal) => request<DTO.CancelDayDiagnosisResponse>('POST', '/ai/diagnose-day/cancel', input, signal),
  diagnoseTrade: (input: DTO.DiagnoseTradeRequest, signal?: AbortSignal) => request<DTO.TradeAIDraft>('POST', '/ai/diagnose-trade', input, signal),
  batchSuggestTrades: (input: DTO.BatchSuggestTradesRequest, signal?: AbortSignal) => request<DTO.BatchSuggestTradesResponse>('POST', '/ai/batch-suggest-trades', input, signal),
  suggestCSVMapping: (input: DTO.CSVMappingSuggestRequest, signal?: AbortSignal) => request<DTO.CSVMappingSuggestResponse>('POST', '/ai/suggest-csv-mapping', input, signal),
  extractPatternCard: (input: DTO.ExtractPatternCardRequest, signal?: AbortSignal) => request<DTO.ExtractPatternCardResponse>('POST', '/ai/extract-pattern-card', input, signal),
  auditAnalytics: (input: DTO.AnalyticsAuditRequest, signal?: AbortSignal) => request<DTO.AnalyticsAuditResponse>('POST', '/ai/audit-analytics', input, signal),
  auditStocks: (input: DTO.StockAuditRequest, signal?: AbortSignal) => request<DTO.StockAuditResponse>('POST', '/ai/audit-stocks', input, signal),
  fetchExternalReference: (input: DTO.FetchReferenceRequest, signal?: AbortSignal) => request<DTO.FetchReferenceResponse>('POST', '/ai/fetch-reference', input, signal),
  getDayChat: (query: DTO.DayChatQuery, signal?: AbortSignal) => request<DTO.DayChatThread>('GET', withQuery('/ai/day-chat', query), undefined, signal),
  sendDayChat: (input: DTO.DayChatRequest, signal?: AbortSignal) => request<DTO.DayChatTurn>('POST', '/ai/day-chat', input, signal),
  clearDayChat: (query: DTO.DayChatQuery, signal?: AbortSignal) => request<void>('DELETE', withQuery('/ai/day-chat', query), undefined, signal, 'void'),
  // memory
  getMemoryStatus: (signal?: AbortSignal) => request<DTO.MemoryStatus>('GET', '/memory/status', undefined, signal),
  listMemoryEntries: (filter: DTO.MemorySearchQuery = {}, signal?: AbortSignal) => request<DTO.MemoryEntry[]>('GET', withQuery('/memory/entries', filter), undefined, signal),
  searchMemory: (filter: DTO.MemorySearchQuery, signal?: AbortSignal) => request<DTO.MemorySearchResponse>('GET', withQuery('/memory/search', filter), undefined, signal),
  createMemoryEntry: (input: DTO.MemoryEntryInput, signal?: AbortSignal) => request<DTO.MemoryEntry>('POST', '/memory/entries', input, signal),
  importMemoryMarkdown: (input: DTO.MemoryImportMarkdownRequest, signal?: AbortSignal) => request<DTO.MemoryImportMarkdownResult>('POST', '/memory/import-markdown', input, signal),
  importMemoryDocx: (file: File, options: { title?: string; tags?: string[]; workbook_id?: string } = {}, signal?: AbortSignal) => {
    const data = multipart(file);
    if (options.title) data.set('title', options.title);
    if (options.tags && options.tags.length > 0) data.set('tags', options.tags.join(','));
    if (options.workbook_id) data.set('workbook_id', options.workbook_id);
    return request<DTO.MemoryImportMarkdownResult>('POST', '/memory/import-docx', data, signal);
  },
  deleteMemoryEntry: (id: string, signal?: AbortSignal) => request<void>('DELETE', `/memory/entries/${segment(id)}`, undefined, signal, 'void'),
  rebuildMemoryIndex: (signal?: AbortSignal) => request<DTO.MemoryStatus>('POST', '/memory/rebuild-index', undefined, signal),
  // intraday
  getHistory: (filter: DTO.HistoryFilter = {}, signal?: AbortSignal) => request<DTO.HistoryResult>('GET', withQuery('/intraday/trades', filter), undefined, signal),
  getTrade: (id: string, signal?: AbortSignal) => request<DTO.TradeDetail>('GET', `/intraday/trades/${segment(id)}`, undefined, signal),
  createTrade: (input: DTO.TradeInput, signal?: AbortSignal) => request<DTO.TradeSaveResult>('POST', '/intraday/trades', input, signal),
  updateTrade: (id: string, input: DTO.TradeInput, signal?: AbortSignal) => request<DTO.TradeSaveResult>('PUT', `/intraday/trades/${segment(id)}`, input, signal),
  patchTradeReview: (id: string, input: DTO.TradeReviewPatch, signal?: AbortSignal) => request<DTO.TradeDetail>('PATCH', `/intraday/trades/${segment(id)}/review`, input, signal),
  deleteTrade: (id: string, signal?: AbortSignal) => request<void>('DELETE', `/intraday/trades/${segment(id)}`, undefined, signal, 'void'),
  previewTradeImport: (input: DTO.CSVImportInput, signal?: AbortSignal) => request<DTO.CSVImportPreview>('POST', '/intraday/imports/preview', input, signal),
  commitTradeImport: (input: DTO.CSVImportCommitRequest, signal?: AbortSignal) => request<DTO.CSVImportCommit>('POST', '/intraday/imports/commit', input, signal),
  rollbackTradeImport: (id: string, signal?: AbortSignal) => request<DTO.CSVImportRollback>('DELETE', `/intraday/import-batches/${segment(id)}`, undefined, signal),
  listTradeImportBatches: (signal?: AbortSignal) => request<DTO.ImportBatch[]>('GET', '/intraday/import-batches', undefined, signal),
  // analytics
  getOverview: (filter: DTO.AnalyticsFilter = {}, signal?: AbortSignal) => request<DTO.Overview>('GET', withQuery('/analytics/overview', filter), undefined, signal),
  getLastR: (filter: DTO.LastRFilter = {}, signal?: AbortSignal) => request<DTO.Last100RBar[]>('GET', withQuery('/analytics/last-r', filter), undefined, signal),
  getCalendar: (filter: DTO.CalendarFilter, signal?: AbortSignal) => request<DTO.CalendarMonth>('GET', withQuery('/analytics/calendar', filter), undefined, signal),
  getBreakdown: (filter: DTO.BreakdownFilter, signal?: AbortSignal) => request<DTO.DimensionBreakdown>('GET', withQuery('/analytics/breakdown', filter), undefined, signal),
  getCrossMatrix: (filter: DTO.CrossMatrixFilter, signal?: AbortSignal) => request<DTO.CrossMatrix2D>('GET', withQuery('/analytics/cross-matrix', filter), undefined, signal),
  getMAEMFE: (filter: DTO.AnalyticsFilter = {}, signal?: AbortSignal) => request<DTO.MAEMFEScatterPoint[]>('GET', withQuery('/analytics/mae-mfe', filter), undefined, signal),
  getTilt: (filter: DTO.AnalyticsFilter = {}, signal?: AbortSignal) => request<DTO.TiltSummary>('GET', withQuery('/analytics/tilt', filter), undefined, signal),
  // journal
  listWorkbooks: (signal?: AbortSignal) => request<DTO.Workbook[]>('GET', '/journal/workbooks', undefined, signal),
  createWorkbook: (input: DTO.WorkbookInput, signal?: AbortSignal) => request<DTO.Workbook>('POST', '/journal/workbooks', input, signal),
  updateWorkbook: (id: string, input: DTO.WorkbookInput, signal?: AbortSignal) => request<DTO.Workbook>('PUT', `/journal/workbooks/${segment(id)}`, input, signal),
  getWorkbookTrades: (id: string, filter: DTO.HistoryFilter = {}, signal?: AbortSignal) => request<DTO.HistoryResult>('GET', withQuery(`/journal/workbooks/${segment(id)}/trades`, filter), undefined, signal),
  getDailyReview: (id: string, day: string, signal?: AbortSignal) => request<DTO.DailyReview>('GET', `/journal/workbooks/${segment(id)}/days/${segment(day)}`, undefined, signal),
  updateDailyReview: (id: string, day: string, input: DTO.DailyReviewInput, signal?: AbortSignal) => request<DTO.DailyReview>('PUT', `/journal/workbooks/${segment(id)}/days/${segment(day)}`, input, signal),
  // export
  exportJournal: (input: DTO.ExportRequest, signal?: AbortSignal) => request<Blob>('POST', '/export', input, signal, 'blob'),
  // stocks
  listStockAccounts: (signal?: AbortSignal) => request<DTO.StockAccount[]>('GET', '/stocks/accounts', undefined, signal),
  createStockAccount: (input: DTO.StockAccountInput, signal?: AbortSignal) => request<DTO.StockAccount>('POST', '/stocks/accounts', input, signal),
  updateStockAccount: (id: string, input: DTO.StockAccountInput, signal?: AbortSignal) => request<DTO.StockAccount>('PUT', `/stocks/accounts/${segment(id)}`, input, signal),
  listStockActivities: (filter: DTO.StockActivityFilter = {}, signal?: AbortSignal) => request<DTO.StockActivityPage>('GET', withQuery('/stocks/activities', filter), undefined, signal),
  dryRunStockActivity: (input: DTO.StockActivityDryRunInput, signal?: AbortSignal) => request<DTO.StockActivityImpact>('POST', '/stocks/activities/dry-run', input, signal),
  createStockActivity: (input: DTO.StockActivityInput, signal?: AbortSignal) => request<DTO.StockActivity>('POST', '/stocks/activities', input, signal),
  updateStockActivity: (id: string, input: DTO.StockActivityInput, signal?: AbortSignal) => request<DTO.StockActivity>('PUT', `/stocks/activities/${segment(id)}`, input, signal),
  deleteStockActivity: (id: string, signal?: AbortSignal) => request<void>('DELETE', `/stocks/activities/${segment(id)}`, undefined, signal, 'void'),
  previewStockImport: (input: DTO.StockCSVImportInput, signal?: AbortSignal) => request<DTO.StockCSVImportPreview>('POST', '/stocks/imports/preview', input, signal),
  commitStockImport: (input: DTO.StockCSVImportInput, signal?: AbortSignal) => request<DTO.StockCSVImportCommit>('POST', '/stocks/imports/commit', input, signal),
  rollbackStockImport: (id: string, signal?: AbortSignal) => request<DTO.StockCSVImportRollback>('DELETE', `/stocks/import-batches/${segment(id)}`, undefined, signal),
  listStockImportBatches: (signal?: AbortSignal) => request<DTO.ImportBatch[]>('GET', '/stocks/import-batches', undefined, signal),
  getHoldings: (filter: DTO.HoldingFilter = {}, signal?: AbortSignal) => request<DTO.HoldingPosition[]>('GET', withQuery('/stocks/holdings', filter), undefined, signal),
  getStockOverview: (filter: DTO.StockFilter = {}, signal?: AbortSignal) => request<DTO.StockOverview>('GET', withQuery('/stocks/overview', filter), undefined, signal),
  getStockPerformance: (filter: DTO.StockFilter = {}, signal?: AbortSignal) => request<DTO.StockPerformance>('GET', withQuery('/stocks/performance', filter), undefined, signal),
  listQuotes: (filter: DTO.StockQuoteFilter = {}, signal?: AbortSignal) => request<DTO.StockQuotePoint[]>('GET', withQuery('/stocks/quotes', filter), undefined, signal),
  backfillQuotes: (input: DTO.QuoteBackfillRequest, signal?: AbortSignal) => request<DTO.QuoteBackfillItem[]>('POST', '/stocks/quotes/backfill', input, signal),
  importQuotes: (input: DTO.QuoteImportInput, signal?: AbortSignal) => request<DTO.QuoteImportResult>('POST', '/stocks/quotes/import', input, signal),
  refreshQuotes: (input: DTO.QuoteRefreshRequest, signal?: AbortSignal) => request<DTO.QuoteRefresh>('POST', '/stocks/quotes/refresh', input, signal),
  updateQuote: (symbol: string, input: DTO.StockQuoteInput, signal?: AbortSignal) => request<DTO.StockQuote>('PUT', `/stocks/quotes/${segment(symbol)}`, input, signal),
  updatePositionPlan: (id: string, symbol: string, input: DTO.StockPositionPlanInput, signal?: AbortSignal) => request<DTO.StockPositionPlan>('PUT', `/stocks/accounts/${segment(id)}/position-plans/${segment(symbol)}`, input, signal),
  // marketdata
  getKlineStatus: (signal?: AbortSignal) => request<DTO.KlineStatus>('GET', '/marketdata/status', undefined, signal),
  getKlines: (query: DTO.KlineQuery, signal?: AbortSignal) => request<DTO.KlineSeriesResponse>('GET', withQuery('/marketdata/klines', query), undefined, signal),
  fetchKlines: (input: DTO.KlineFetchRequest, signal?: AbortSignal) => request<DTO.KlineFetchResult>('POST', '/marketdata/fetch', input, signal),
  importKlinesCSV: (input: DTO.KlineImportCSVRequest, signal?: AbortSignal) => request<DTO.KlineImportCSVResult>('POST', '/marketdata/import-csv', input, signal),
  backfillExcursions: (input: DTO.ExcursionBackfillRequest, signal?: AbortSignal) => request<DTO.ExcursionBackfillResult>('POST', '/marketdata/backfill-excursions', input, signal),
  clearKlines: (query: DTO.KlineDeleteQuery = {}, signal?: AbortSignal) => request<void>('DELETE', withQuery('/marketdata/klines', query), undefined, signal, 'void'),
  // agent workbench
  getAgentContextPreview: (query: DTO.AgentContextPreviewQuery, signal?: AbortSignal) => request<DTO.AgentContextPreview>('GET', withQuery('/agent/context-preview', query), undefined, signal),
  listAgentRuns: (query: DTO.AgentRunListQuery = {}, signal?: AbortSignal) => request<DTO.AgentRunSummary[]>('GET', withQuery('/agent/runs', query), undefined, signal),
  createAgentRun: (input: DTO.AgentCreateRunRequest, signal?: AbortSignal) => request<DTO.AgentRunDetail>('POST', '/agent/runs', input, signal),
  getAgentRun: (id: string, signal?: AbortSignal) => request<DTO.AgentRunDetail>('GET', `/agent/runs/${segment(id)}`, undefined, signal),
  deleteAgentRun: (id: string, signal?: AbortSignal) => request<void>('DELETE', `/agent/runs/${segment(id)}`, undefined, signal, 'void'),
  cancelAgentRun: (id: string, signal?: AbortSignal) => request<DTO.AgentCancelResponse>('POST', `/agent/runs/${segment(id)}/cancel`, undefined, signal),
  forceAgentStage2: (id: string, signal?: AbortSignal) => request<DTO.AgentRunDetail>('POST', `/agent/runs/${segment(id)}/stage2`, undefined, signal),
  sendAgentChat: (id: string, input: DTO.AgentChatRequest, signal?: AbortSignal) => request<DTO.AgentFollowupTurn>('POST', `/agent/runs/${segment(id)}/chat`, input, signal),
};
