//! 저장 상자보다 큰 수식 배치는 상자 윗변부터 그린다. 저장 기준선에 맞추면 첫 행이
//! 본문 위로 나가 잘린다. samples/issue-505-equations.hwp: 2행째가 두 줄인 CASES.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

fn equation(node: &RenderNode) -> Option<&RenderNode> {
    if matches!(node.node_type, Kind::Equation(_)) {
        return Some(node);
    }
    node.children.iter().find_map(equation)
}

#[test]
fn first_row_of_a_tall_cases_block_stays_inside_the_frame() {
    let bytes = include_bytes!("../../samples/issue-505-equations.hwp");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(0).unwrap();
    let Kind::Equation(eq) = &equation(&tree.root).unwrap().node_type else {
        unreachable!()
    };
    assert!(eq.layout_box.y >= 0.0, "layout top {}", eq.layout_box.y);
}
