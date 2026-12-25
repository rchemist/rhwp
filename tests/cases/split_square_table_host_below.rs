//! 옆자리가 없는 어울림 표가 쪽을 넘으면 호스트 글줄은 마지막 조각 뒤에 온다. 저장 글줄의
//! 좌표(다음 쪽)를 첫 조각의 원점으로 쓰지 않는다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

fn collect<'a>(node: &'a RenderNode, nodes: &mut Vec<&'a RenderNode>) {
    nodes.push(node);
    for child in &node.children {
        collect(child, nodes);
    }
}

#[test]
fn first_fragment_starts_after_the_previous_paragraph() {
    let bytes = include_bytes!("../../samples/issue1891_external_bindata_link.hwpx");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(26).unwrap();
    let mut nodes = vec![];
    collect(&tree.root, &mut nodes);
    let column = nodes
        .iter()
        .find(|node| matches!(node.node_type, Kind::Column(_)))
        .unwrap();
    let previous_bottom = nodes
        .iter()
        .find_map(|node| match &node.node_type {
            Kind::TextRun(run) if run.para_index == Some(144) => {
                Some(node.bbox.y + node.bbox.height)
            }
            _ => None,
        })
        .unwrap();
    let table = nodes
        .iter()
        .find(|node| matches!(&node.node_type, Kind::Table(t) if t.para_index == Some(145)))
        .unwrap();
    assert!(
        table.bbox.y - previous_bottom < 40.0,
        "table top {}, previous paragraph bottom {previous_bottom}",
        table.bbox.y
    );
    let body_bottom = column.bbox.y + column.bbox.height;
    assert!(
        table.bbox.y + table.bbox.height <= body_bottom + 1.0,
        "table bottom {}, body bottom {body_bottom}",
        table.bbox.y + table.bbox.height
    );
    let title_on_first_page = nodes.iter().any(|node| {
        matches!(&node.node_type, Kind::TextRun(run)
            if run.para_index == Some(145) && run.cell_context.is_none() && !run.text.is_empty())
    });
    assert!(
        !title_on_first_page,
        "the host title belongs after the table"
    );
}
