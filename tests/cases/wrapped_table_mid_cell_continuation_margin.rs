//! 어울림 다행 표의 이어받는 조각은 칸 중간에서 잘려도 쪽 위에서 바깥 위 여백(283HU)을 연다.
//! pdf/task1745/table_text_anchor_wrap-hwp-2020.pdf 3쪽 윗 괘선 = 79.3px.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

fn table_top(node: &RenderNode) -> Option<f64> {
    match &node.node_type {
        Kind::Table(table) if table.para_index == Some(0) => Some(node.bbox.y),
        _ => node.children.iter().find_map(table_top),
    }
}

#[test]
fn continued_fragments_start_below_the_outer_margin() {
    let bytes = include_bytes!("../../samples/task1745/table_text_anchor_wrap.hwp");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    for page in [1, 2] {
        let tree = doc.build_page_render_tree(page).unwrap();
        let top = table_top(&tree.root).expect("table");
        assert!((top - 79.4).abs() < 0.5, "page {page} top {top}");
    }
}
