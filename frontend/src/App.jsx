import { useEffect, useState } from 'react'
import axios from 'axios'

const STATUS_STYLES = {
  loading: 'bg-gray-100 text-gray-700',
  connected: 'bg-green-100 text-green-800',
  error: 'bg-red-100 text-red-800',
}

const STATUS_MESSAGES = {
  loading: 'Checking backend connection...',
  connected: 'Backend connected',
  error: 'Cannot reach the backend. Is it running on port 5000?',
}

function App() {
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    const controller = new AbortController()

    axios
      .get('/api/health', { signal: controller.signal, timeout: 5000 })
      .then((res) => setStatus(res.data?.status === 'ok' ? 'connected' : 'error'))
      .catch((err) => {
        if (!axios.isCancel(err)) setStatus('error')
      })

    return () => controller.abort()
  }, [])

  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-6 bg-slate-50 p-6">
      <h1 className="text-3xl font-bold text-slate-900 text-center">
        AI Marketing Intelligence Assistant
      </h1>
      <p
        role="status"
        className={`rounded-full px-4 py-2 text-sm font-medium ${STATUS_STYLES[status]}`}
      >
        {STATUS_MESSAGES[status]}
      </p>
    </main>
  )
}

export default App
