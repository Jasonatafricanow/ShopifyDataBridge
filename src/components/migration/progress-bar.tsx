"use client"
import { useEffect, useState } from "react"
import { authHeaders } from "@/lib/client-auth"

interface ProgressData {
  type: string
  status: "pending" | "running" | "completed" | "failed"
  total: number
  success: number
  failed: number
}

const STATUS_LABELS: Record<ProgressData["status"], string> = {
  pending: "",
  running: " running...",
  completed: " complete",
  failed: " failed",
}

const TERMINAL_STATUSES = new Set(["completed", "failed"])

export function MigrationProgressBar({ migrationId }: { migrationId: string }) {
  const [progress, setProgress] = useState<ProgressData | null>(null)
  const [pollError, setPollError] = useState<string | null>(null)

  useEffect(() => {
    if (!migrationId) return
    setPollError(null)
    const interval = setInterval(async () => {
      try {
        const headers = authHeaders()
        if (!headers) { clearInterval(interval); return }
        const res = await fetch(`/api/admin/migration/progress?id=${migrationId}`, { headers })
        if (!res.ok) {
          setPollError(`进度查询失败 (HTTP ${res.status})`)
          clearInterval(interval)
          return
        }
        const data = (await res.json()).data
        setProgress(data)
        setPollError(null)
        if (TERMINAL_STATUSES.has(data?.status)) {
          clearInterval(interval)
        }
      } catch (err) {
        setPollError(err instanceof Error ? err.message : "进度查询失败")
      }
    }, 1000)
    return () => clearInterval(interval)
  }, [migrationId])

  if (!progress) {
    return pollError ? (
      <div className="bg-red-50 rounded-xl border border-red-100 p-4 mb-4 text-xs text-red-700">
        进度查询失败：{pollError}
      </div>
    ) : null
  }

  const total = progress.total || 1
  const done = progress.success + progress.failed
  const pct = Math.round((done / total) * 100)

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6 mb-4">
      <h3 className="text-sm font-semibold text-gray-900 mb-2">
        {progress.type}
        {STATUS_LABELS[progress.status]}
      </h3>
      <div className="w-full bg-gray-200 rounded-full h-2.5">
        <div
          className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-xs text-gray-500 mt-1">
        {done} / {total} ({pct}%)
      </p>
      {pollError && (
        <p className="text-xs text-red-600 mt-2">进度查询失败：{pollError}</p>
      )}
    </div>
  )
}
