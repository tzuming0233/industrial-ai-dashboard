import type { ReactNode } from 'react'
import { useOpenBusiness } from '../navigation'

// 어느 화면에서든 사업 이름을 누르면 그 사업의 상세 화면으로 들어간다(ERP처럼 파고들기).
export default function BusinessLink({ id, children }: { id: number; children: ReactNode }) {
  const 열기 = useOpenBusiness()
  if (!열기) return <>{children}</>
  return (
    <button
      type="button"
      className="biz-link"
      title="사업 상세 보기"
      onClick={(e) => {
        e.stopPropagation()
        열기(id)
      }}
    >
      {children}
    </button>
  )
}
