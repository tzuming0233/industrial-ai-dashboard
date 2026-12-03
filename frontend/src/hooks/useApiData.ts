import { useCallback, useEffect, useRef, useState } from 'react'
import { 오류_메시지 } from '../api'

// 탭 페이지들의 공통 데이터 로딩 — 실패를 삼키지 않고 오류 문구와 '다시 시도'를 돌려주며,
// 갱신_신호가 바뀌면(AI 채팅이 데이터를 고친 직후 등) 화면을 비우지 않고 조용히 다시 불러온다.
export function useApiData<T>(불러오기: () => Promise<T>, 갱신_신호 = 0) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [재시도_횟수, set재시도_횟수] = useState(0)
  const 함수_ref = useRef(불러오기)

  useEffect(() => {
    함수_ref.current = 불러오기
  })

  useEffect(() => {
    let 취소됨 = false
    함수_ref
      .current()
      .then((결과) => {
        if (취소됨) return
        setData(결과)
        setError(null)
      })
      .catch((e) => {
        if (!취소됨) setError(오류_메시지(e))
      })
      .finally(() => {
        if (!취소됨) setLoading(false)
      })
    return () => {
      취소됨 = true
    }
  }, [갱신_신호, 재시도_횟수])

  const 다시_시도 = useCallback(() => {
    setError(null)
    setLoading(true)
    set재시도_횟수((v) => v + 1)
  }, [])

  return { data, error, loading, 다시_시도 }
}
