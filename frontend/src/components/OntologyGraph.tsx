import { useEffect, useRef } from 'react'
import { DataSet } from 'vis-data'
import { Network } from 'vis-network'
import { useDarkMode, 차트_글자색 } from '../theme'

export type 그래프_노드 = {
  id: number
  label: string
  title: string
  color: string
  shape: 'box' | 'dot'
  size: number
  borderWidth: number
}

export type 그래프_엣지 = {
  id: number
  from: number
  to: number
  label: string
  title: string
  color: string
}

type Props = {
  nodes: 그래프_노드[]
  edges: 그래프_엣지[]
  height?: number
  onNodeClick: (id: number) => void
  onEdgeClick?: (id: number) => void
  // 하단 "관계 추가" 매니퓰레이션 버튼으로 두 노드를 드래그해 연결하면 호출된다.
  // 실제 저장은 하지 않고(반환값으로 vis의 로컬 추가를 취소) 부모가 기존
  // 관계유형 입력 폼을 그 두 노드로 미리 채운 채 열도록 위임한다. 안 넘기면
  // (예: 노트 편집 화면의 미니 그래프) 드래그 편집 자체가 비활성화된다.
  onDragConnect?: (fromId: number, toId: number) => void
  // 노트 편집 화면 등 작은 임베드 뷰에서는 내비게이션 버튼을 숨긴다.
  compact?: boolean
}

export default function OntologyGraph({
  nodes,
  edges,
  height = 460,
  onNodeClick,
  onEdgeClick,
  onDragConnect,
  compact = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const callbacksRef = useRef({ onNodeClick, onEdgeClick, onDragConnect })
  callbacksRef.current = { onNodeClick, onEdgeClick, onDragConnect }
  // vis-network는 캔버스에 직접 그려 CSS 변수를 못 읽으므로, 라벨색을 현재 모드에 맞춰 넘긴다.
  const 라벨색 = 차트_글자색(useDarkMode()).본문
  // 콜백 자체는 callbacksRef로 최신 값을 읽으니, 그래프를 다시 만들 기준은 "드래그 연결을
  // 쓰느냐"뿐이다 — 부모가 매 렌더 새 함수를 넘겨도 그래프가 재생성되지 않게.
  const 드래그_연결_사용 = !!onDragConnect

  useEffect(() => {
    if (!containerRef.current) return

    const nodeSet = new DataSet(nodes)
    const edgeSet = new DataSet(
      edges.map((e) => ({ ...e, color: { color: e.color, highlight: e.color }, arrows: 'to', width: 2 })),
    )

    const network = new Network(
      containerRef.current,
      { nodes: nodeSet, edges: edgeSet },
      {
        height: `${height}px`,
        interaction: { hover: true, navigationButtons: !compact, keyboard: !compact, zoomView: !compact },
        nodes: { font: { size: 16, face: 'Pretendard, Malgun Gothic, sans-serif', color: 라벨색 } },
        edges: {
          font: { size: 12, align: 'top', face: 'Pretendard, Malgun Gothic, sans-serif', color: 라벨색 },
          smooth: { enabled: true, type: 'continuous', roundness: 0.5 },
        },
        physics: {
          solver: 'repulsion',
          repulsion: { nodeDistance: 200, centralGravity: 0.15, springLength: 200, springConstant: 0.03, damping: 0.9 },
          stabilization: { enabled: true, iterations: 300, fit: true },
        },
        // 한글 라벨(locale/locales)은 vis-network 내부에서 "en" 로케일 존재를 전제하는
        // 폴백 코드가 있어(예: 닫기 버튼 aria-label) 커스텀 로케일을 통째로 지정하면
        // 그 폴백이 깨져 크래시로 이어진다 — 안전하게 기본 영어 라벨을 그대로 쓴다.
        ...(드래그_연결_사용
          ? {
              manipulation: {
                enabled: true,
                addNode: false,
                editEdge: false,
                deleteNode: false,
                deleteEdge: false,
                addEdge: (edgeData: { from: number; to: number }, callback: (data: unknown) => void) => {
                  if (edgeData.from !== edgeData.to) {
                    callbacksRef.current.onDragConnect?.(edgeData.from, edgeData.to)
                  }
                  callback(null) // 로컬 데이터셋에는 추가하지 않는다 — 실제 저장은 부모의 확인 폼을 거친다.
                },
              },
            }
          : {}),
      },
    )

    network.on('click', (params) => {
      if (params.nodes && params.nodes.length > 0) callbacksRef.current.onNodeClick(params.nodes[0])
      else if (params.edges && params.edges.length > 0) callbacksRef.current.onEdgeClick?.(params.edges[0])
    })

    return () => network.destroy()
  }, [nodes, edges, height, compact, 드래그_연결_사용, 라벨색])

  return <div ref={containerRef} className="ontology-graph-container" style={{ height }} />
}
