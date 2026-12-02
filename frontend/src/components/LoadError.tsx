// 불러오기·저장 실패를 빈 화면이나 '0건'처럼 보이게 두지 않고, 사유와 함께 다시 시도할 수 있게 한다.
export default function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="alert alert-error alert-with-action" role="alert">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          다시 시도
        </button>
      )}
    </div>
  )
}
