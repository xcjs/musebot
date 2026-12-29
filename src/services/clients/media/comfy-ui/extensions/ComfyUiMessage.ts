export interface ComfyUiMessage {
  data: ComfyUiMessageData;
  type: ComfyUiMessageType;
}

export interface ComfyUiMessageData {
  node: unknown;
  prompt_id: string;
  exception_message?: string;
}

export enum ComfyUiMessageType {
  CrysToolsMonitor = 'crystools.monitor',
  Executed = 'executed',
  Executing = 'executing',
  ExecutionError = 'execution_error',
  ExecutionInterrupted = 'execution_interrupted',
  ExecutionSuccess = 'execution_success',
  Status = 'status',
}
