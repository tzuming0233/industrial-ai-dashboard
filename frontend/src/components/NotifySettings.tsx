import { useEffect, useState } from 'react'
import { getNotifySettings, saveNotifySettings, sendTestNotify, 오류_메시지, type 알림_설정 } from '../api'

// 일정 탭의 '메일 알림' 패널 — 내 계정으로 받을 주소와 범위(내 담당 / 팀 전체)를 저장한다.
export default function NotifySettings({ onClose }: { onClose: () => void }) {
  const [설정, set설정] = useState<알림_설정 | null>(null)
  const [이메일, set이메일] = useState('')
  const [범위, set범위] = useState('내 담당')
  const [처리중, set처리중] = useState(false)
  const [안내, set안내] = useState<{ 종류: 'ok' | 'error'; 문구: string } | null>(null)

  useEffect(() => {
    getNotifySettings()
      .then((s) => {
        set설정(s)
        set이메일(s.이메일)
        set범위(s.범위)
      })
      .catch((e) => set안내({ 종류: 'error', 문구: 오류_메시지(e) }))
  }, [])

  async function 저장() {
    set처리중(true)
    set안내(null)
    try {
      const s = await saveNotifySettings(이메일.trim(), 범위)
      set설정(s)
      set안내({ 종류: 'ok', 문구: s.이메일 ? '저장했습니다.' : '메일 알림을 껐습니다.' })
    } catch (e) {
      set안내({ 종류: 'error', 문구: 오류_메시지(e) })
    } finally {
      set처리중(false)
    }
  }

  async function 테스트() {
    set처리중(true)
    set안내(null)
    try {
      const r = await sendTestNotify()
      set안내({ 종류: 'ok', 문구: `${r.받는이}로 보냈습니다. 받은편지함을 확인해 주세요.` })
    } catch (e) {
      set안내({ 종류: 'error', 문구: 오류_메시지(e) })
    } finally {
      set처리중(false)
    }
  }

  const 변경됨 = 설정 !== null && (이메일.trim() !== 설정.이메일 || 범위 !== 설정.범위)

  return (
    <div className="notify-panel">
      <div className="notify-panel-head">
        <h3 className="chart-title">메일 알림</h3>
        <button type="button" className="btn btn-secondary notify-close" onClick={onClose}>
          닫기
        </button>
      </div>
      {설정 === null && !안내 ? (
        <p className="schedule-sub">불러오는 중...</p>
      ) : (
        <>
          <p className="schedule-sub">
            평일 오전 {설정?.발송_시각 ?? 8}시(한국시간)에 지연·7일 이내 일정을 요약해 보냅니다. 알릴 일정이 없는 날은
            보내지 않습니다.
          </p>
          {설정 && !설정.발송_가능 && (
            <div className="alert alert-warning">
              서버에 메일 발송 설정(SMTP)이 아직 없어 주소만 저장됩니다. 관리자가 설정하면 그때부터 발송됩니다.
            </div>
          )}
          <div className="notify-form">
            <input
              type="email"
              className="text-input"
              placeholder="받을 이메일 주소 (비우면 알림 끔)"
              value={이메일}
              onChange={(e) => set이메일(e.target.value)}
              aria-label="받을 이메일 주소"
            />
            <div className="segmented" role="group" aria-label="알림 범위">
              {(설정?.범위_옵션 ?? ['내 담당', '팀 전체']).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`segmented-item ${범위 === v ? 'segmented-item-active' : ''}`}
                  onClick={() => set범위(v)}
                >
                  {v}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-primary" disabled={처리중 || !변경됨} onClick={저장}>
              저장
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={처리중 || !설정?.발송_가능 || !설정?.이메일 || 변경됨}
              onClick={테스트}
              title={!설정?.발송_가능 ? '서버 메일 설정이 필요합니다' : 변경됨 ? '먼저 저장해 주세요' : undefined}
            >
              테스트 메일
            </button>
          </div>
          <p className="schedule-sub">
            ‘내 담당’은 일정 담당자(비어 있으면 사업 담당자)에 내 계정 이름이 들어간 일정만 보냅니다.
          </p>
          {안내 && (
            <p className={안내.종류 === 'ok' ? 'notify-ok' : 'proposal-error'} role="status">
              {안내.문구}
            </p>
          )}
        </>
      )}
    </div>
  )
}
