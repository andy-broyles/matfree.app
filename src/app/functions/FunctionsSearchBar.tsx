'use client'

import { useState, useEffect } from 'react'

export default function FunctionsSearchBar({ totalCount }: { totalCount: number }) {
  const [query, setQuery] = useState('')
  const [matchCount, setMatchCount] = useState(totalCount)

  useEffect(() => {
    const q = query.trim().toLowerCase()
    const sections = document.querySelectorAll<HTMLElement>('[data-cat-section]')
    let visibleTotal = 0

    sections.forEach(sec => {
      const cards = sec.querySelectorAll<HTMLElement>('[data-fn-search]')
      let secVisible = 0
      cards.forEach(card => {
        const hay = card.getAttribute('data-fn-search') ?? ''
        const show = !q || hay.includes(q)
        card.style.display = show ? '' : 'none'
        if (show) {
          secVisible++
          visibleTotal++
        }
      })
      sec.style.display = secVisible > 0 ? '' : 'none'
    })

    setMatchCount(visibleTotal)
  }, [query, totalCount])

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      marginBottom: 16,
      padding: '10px 14px',
      borderRadius: 10,
      border: '1px solid var(--border)',
      background: 'var(--bg-card)',
    }}>
      <input
        type="search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder={`Filter ${totalCount} functions by name, syntax, or keyword (e.g. ode45, svd, fft, bessel)…`}
        aria-label="Filter functions"
        style={{
          flex: 1,
          background: 'transparent',
          border: 'none',
          color: 'var(--text)',
          fontSize: 14,
          outline: 'none',
          fontFamily: 'var(--font-sans)',
        }}
      />
      <span style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>
        {query.trim() ? `${matchCount} / ${totalCount}` : `${totalCount} functions`}
      </span>
      {query && (
        <button
          type="button"
          onClick={() => setQuery('')}
          style={{
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border)',
            color: 'var(--text-muted)',
            borderRadius: 5,
            padding: '2px 8px',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          Clear
        </button>
      )}
    </div>
  )
}
