import { useState } from 'react'
import { AdminNavigation } from './AdminNavigation'
import { AdminPublicEngineAIPage } from '../features/admin/AdminPublicEngineAIPage'
import AiNarrativesPanel from '../features/ai-narratives/AiNarrativesPanel'
import './admin-analysis.css'

export function AdminAnalysisPage() {
  const [draftUnsettled, setDraftUnsettled] = useState(false)
  const [engineUnsettled, setEngineUnsettled] = useState(false)
  return <main className="admin-analysis" aria-labelledby="admin-analysis-title">
    <header className="admin-analysis__header">
      <div>
        <p className="admin-analysis__eyebrow">AREA PENGELOLA · REVIEW WAJIB</p>
        <h1 id="admin-analysis-title">Peninjauan Analisis</h1>
        <p className="admin-analysis__intro">Bandingkan fakta tersimpan dengan penjelasan AI sebelum mengambil keputusan. Review kandidat angka tetap berada di Kelola Sumber.</p>
      </div>
    </header>
    <div inert={draftUnsettled || engineUnsettled ? true : undefined}>
      <AdminNavigation active="analysis" busy={draftUnsettled || engineUnsettled} />
    </div>
    <div inert={draftUnsettled ? true : undefined}>
      <AdminPublicEngineAIPage onUnsettledChange={setEngineUnsettled} />
    </div>
    <div inert={engineUnsettled ? true : undefined}>
      <AiNarrativesPanel onUnsettledChange={setDraftUnsettled} />
    </div>
  </main>
}
