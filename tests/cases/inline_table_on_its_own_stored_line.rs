//! 글 끝의 글자처럼 표가 저장된 다음 줄에서 시작하면 줄 왼쪽부터 놓는다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

fn table_x(node: &RenderNode) -> Option<f64> {
    match &node.node_type {
        Kind::Table(table) if table.para_index == Some(27) => Some(node.bbox.x),
        _ => node.children.iter().find_map(table_x),
    }
}

#[test]
fn table_starts_at_the_left_of_its_line() {
    let bytes = include_bytes!("../../samples/issue7018/2769535-records-inspection-plan.hwpx");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(1).unwrap();
    let x = table_x(&tree.root).expect("table");
    assert!(x < 90.0, "table x {x}");
}
