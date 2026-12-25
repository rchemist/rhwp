//! 영역(cellzone) 대각선의 시작 칸이 자기 대각선을 따로 가지면 둘 다 그린다.
//! samples/대각선샘플.hwpx: 3행 3열 칸의 빨간 대각선 위에 2칸짜리 영역 대각선이 겹친다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

/// `#FF0000` 의 ColorRef(BGR) 값.
const RED: u32 = 0x0000_00FF;

fn red_diagonals(node: &RenderNode) -> usize {
    let own = matches!(&node.node_type, Kind::Line(line)
        if line.style.color == RED
            && (line.x1 - line.x2).abs() > 1.0
            && (line.y1 - line.y2).abs() > 1.0);
    usize::from(own) + node.children.iter().map(red_diagonals).sum::<usize>()
}

#[test]
fn start_cell_keeps_its_own_diagonal_under_a_zone_diagonal() {
    for bytes in [
        include_bytes!("../../samples/대각선샘플.hwpx").as_slice(),
        include_bytes!("../../samples/대각선샘플.hwp").as_slice(),
    ] {
        let doc = DocumentCore::from_bytes(bytes).unwrap();
        let tree = doc.build_page_render_tree(0).unwrap();
        // SLIM_THICK_SLIM 선 셋을 두 방향으로 긋는다.
        assert_eq!(red_diagonals(&tree.root), 6);
    }
}
