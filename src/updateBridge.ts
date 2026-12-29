import { Channel, invoke } from '@tauri-apps/api/core'

type Request = { type: 'check' | 'cancel' } | { type: 'download' | 'install'; version: string }

export async function update(request: Request, onProgress?: (percent: number) => void) {
  const channel = new Channel<number>(onProgress)
  return invoke<string | null>('update', { request, channel })
}
