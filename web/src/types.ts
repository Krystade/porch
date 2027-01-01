export interface PorchEvent {
  id: string; kind: 'ring' | 'motion'; at: number; camera: string;
  status: 'recording' | 'ready' | 'failed' | 'missed'; tags?: string[];
  snapshot?: string | null; clip?: string | null; durationS?: number; error?: string;
  bytes?: number; kept?: boolean; keptBy?: string;
  /** Who our own face groups found, by people/{id}. */
  people?: string[];
  names?: string[]; description?: string | null; unusual?: boolean; transcript?: string | null; source?: 'ring' | 'porch';
}
export interface StorageStatus { at: number; rollingBytes: number; keptBytes: number; limitBytes: number; keptLimitBytes: number; oldestAt: number | null }
export interface CameraStatus { id: string; name: string; model?: string; battery?: number | null; wifi?: number | null; wired?: boolean; /** Ring has lost the doorbell. */ offline?: boolean }
/** ringOk false: the PC runs but can't read Ring; lastError says why. */
export interface RecorderStatus { at: number; cameras?: CameraStatus[]; ringOk?: boolean; lastError?: string | null }
