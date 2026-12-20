export interface PorchEvent {
  id: string; kind: 'ring' | 'motion'; at: number; camera: string;
  status: 'recording' | 'ready' | 'failed' | 'missed'; tags?: string[];
  snapshot?: string | null; clip?: string | null; durationS?: number; error?: string;
}
export interface CameraStatus { id: string; name: string; model?: string; battery?: number | null; wifi?: number | null; wired?: boolean }
export interface RecorderStatus { at: number; cameras?: CameraStatus[] }
