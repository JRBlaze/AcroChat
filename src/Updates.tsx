import { useEffect, useState } from 'react'
import { version } from '../package.json'
import { update } from './updateBridge'

type Phase = 'checking' | 'offline' | 'current' | 'available' | 'downloading' | 'ready' | 'installing'

export function useUpdates() {
  const [phase, setPhase] = useState<Phase>('checking')
  const [available, setAvailable] = useState('')
  const [percent, progress] = useState(0)
  const [error, warn] = useState('')

  async function check() {
    warn('')
    setPhase('checking')
    try {
      const release = await update({ type: 'check' })
      setAvailable(release || '')
      setPhase(release ? 'available' : 'current')
    } catch {
      setPhase('offline')
    }
  }
  useEffect(() => {
    void check()
  }, [])

  async function download() {
    warn('')
    progress(0)
    setPhase('downloading')
    try {
      const verified = await update({ type: 'download', version: available }, progress)
      setPhase(verified ? 'ready' : 'available')
    } catch {
      warn(
        'Download or signature check failed. Nothing was installed. Check your connection and try again.',
      )
      setPhase('available')
    }
  }
  async function cancel() {
    try {
      await update({ type: 'cancel' })
    } catch {
      warn('Could not stop the download. Installation still requires your approval.')
    }
  }
  async function install() {
    setPhase('installing')
    warn('')
    try {
      await update({ type: 'install', version: available })
    } catch {
      warn(
        'Installation did not finish. Check permissions and disk space, then download the update again.',
      )
      setPhase('available')
    }
  }
  return { phase, available, percent, error, check, download, cancel, install }
}

export function UpdatePanel({
  status,
  idle,
  platform,
  close,
}: {
  status: ReturnType<typeof useUpdates>
  idle: boolean
  platform: string
  close: () => void
}) {
  const { phase, available, percent, error, check, download, cancel, install } = status
  const checking = phase === 'checking'
  const ready = phase === 'ready'
  const downloading = phase === 'downloading'
  const installing = phase === 'installing'
  const canAct = ready || phase === 'available'
  return (
    <>
      <h3>AcroChat {version}</h3>
      <div role="status">
        {checking && 'Checking GitHub for a newer release…'}
        {phase === 'offline' &&
          'Could not check for updates. Check your connection or try again later. Offline play is available.'}
        {phase === 'current' && 'You’re up to date.'}
        {phase === 'available' && <>AcroChat {available} is available.</>}
        {ready && <>AcroChat {available} is downloaded and verified.</>}
        {downloading && (
          <>
            {percent === 100
              ? 'Verifying signature…'
              : 'Downloading AcroChat ' + available + (percent ? ' · ' + percent + '%' : '…')}
            <progress aria-label="Download progress" max="100" value={percent || undefined} />
          </>
        )}
        {installing && 'Installing the update. Keep AcroChat open until it restarts.'}
      </div>
      {canAct && !idle && (
        <p className="note">Updates are available in the lobby when no sign-in is in progress.</p>
      )}
      {ready && (
        <>
          <p>
            Restarting briefly disconnects Twitch and the OBS overlay. Your settings and saved scores
            stay on this computer.
          </p>
          {platform === 'windows' && (
            <p>
              Windows setup installs AcroChat for your account. If you run the portable copy, use the
              installed app after updating.
            </p>
          )}
          {platform === 'linux' && (
            <p>Your system may request administrator approval for the package upgrade.</p>
          )}
        </>
      )}
      {!canAct && !downloading && !installing && (
        <p>AcroChat checks GitHub at startup. You choose when to download and install updates.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {!installing && <button onClick={close}>{canAct ? 'Later' : 'Close'}</button>}
        {downloading && <button onClick={cancel}>Cancel download</button>}
        {canAct && (
          <button className="primary" disabled={!idle} onClick={ready ? install : download}>
            {ready ? 'Install and restart' : 'Download update'}
          </button>
        )}
        {!checking && !downloading && !installing && !ready && (
          <button onClick={check}>Check for updates</button>
        )}
      </footer>
    </>
  )
}
