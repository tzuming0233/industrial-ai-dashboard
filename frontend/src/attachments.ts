// 채팅 첨부 파일 형식 제한 — AI 채팅 입력창(ChatMain)과 프로젝트 대화 시작 입력창
// (ProjectPage)이 같은 규칙을 쓴다.

export const 허용_확장자 = '.csv,.xlsx,.xls,.pdf,.hwp,.hwpx,.docx,.pptx,.png,.jpg,.jpeg,.gif,.webp'
const _허용_확장자_목록 = 허용_확장자.split(',')

export function 허용된_파일인가(f: File): boolean {
  const 이름 = f.name.toLowerCase()
  return _허용_확장자_목록.some((ext) => 이름.endsWith(ext))
}
