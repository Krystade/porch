// The Ring side behind one small interface, so the pipeline can be tested with a fake camera.
export type EventKind = 'ring' | 'motion';
export interface CameraEvent { kind: EventKind; at: number; ringId?: string; snapshotUuid?: string; person?: boolean;
  /** How it was heard: instant push, or the event-history poll (lags until Ring closes the event). */
  via?: "push" | "active" | "history" }
export interface CameraHealth { model?: string; battery?: number | null; wifi?: number | null; wired?: boolean; /** Ring has lost it: off the Wi-Fi, or its battery is empty. */ offline?: boolean }
export interface Description { tags: string[]; names: string[]; description: string | null }
export interface CameraSource {
  id: string;
  name: string;
  onEvent(cb: (e: CameraEvent) => void): void;
  snapshot(e?: CameraEvent): Promise<Buffer | null>;
  /** Records `seconds` of video + audio into an mp4 at `file`. Hangs up as soon as `stop` says so, keeping what it has. */
  record(file: string, seconds: number, stop?: () => boolean): Promise<void>;
  health(): Promise<CameraHealth>;
  /** Rings/motion the camera's own service logged after `since` (for visits missed while the recorder was off). */
  /** The camera service's own analysis of a visit (null until it's ready). */
  describe?(kind: EventKind, at: number): Promise<Description | null>;
  /** True while the camera service records visits itself (a paid plan or trial): then we fetch its clip instead of streaming. */
  cloudRecording?(): boolean;
  /** The service's own recording of a visit, once it's saved (null until then). */
  cloudClip?(kind: EventKind, at: number): Promise<{ url: string; durationS: number } | null>;
  pastEvents?(since: number): Promise<{ kind: EventKind; at: number }[]>;
}
