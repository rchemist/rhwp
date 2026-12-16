//! 저장 줄이 없는 문서: 쪽 영역 제한을 끈 나눔 안 함 표는 남은 자리에 안 들어가면 다음 쪽으로 간다.
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType};
use rhwp::wasm_api::HwpDocument;

fn walk<'a>(node: &'a RenderNode, nodes: &mut Vec<&'a RenderNode>) {
    nodes.push(node);
    for child in &node.children {
        walk(child, nodes);
    }
}

/// 빈 줄로 쪽 아래까지 채우고 그 끝에 6행 2열 표를 만든다(기본값: 나눔 안 함, 쪽 영역 제한 없음).
fn document_with_table_near_page_bottom() -> HwpDocument {
    let mut doc = HwpDocument::create_empty();
    doc.create_blank_document_native().unwrap();
    for paragraph in 0..38 {
        doc.split_paragraph_native(0, paragraph, 0, None).unwrap();
    }
    let created: serde_json::Value =
        serde_json::from_str(&doc.create_table_native(0, 38, 0, 6, 2).unwrap()).unwrap();
    let para = created["paraIdx"].as_u64().unwrap() as usize;
    let control = created["controlIdx"].as_u64().unwrap() as usize;
    for cell in 0..12 {
        doc.insert_text_in_cell_native(0, para, control, cell, 0, 0, "칸")
            .unwrap();
    }
    doc
}

/// (쪽 번호, 표 위, 표 아래, 본문 아래)
fn table_boxes(core: &DocumentCore) -> Vec<(u32, f64, f64, f64)> {
    let mut found = Vec::new();
    for page in 0..core.page_count() {
        let tree = core.build_page_render_tree(page).unwrap();
        let mut nodes = Vec::new();
        walk(&tree.root, &mut nodes);
        let body = nodes
            .iter()
            .find(|n| matches!(n.node_type, RenderNodeType::Body { .. }))
            .unwrap()
            .bbox;
        for node in &nodes {
            if matches!(node.node_type, RenderNodeType::Table(_)) {
                found.push((
                    page,
                    node.bbox.y,
                    node.bbox.y + node.bbox.height,
                    body.y + body.height,
                ));
            }
        }
    }
    found
}

fn assert_moved_whole_to_second_page(core: &DocumentCore, label: &str) {
    let tables = table_boxes(core);
    assert_eq!(tables.len(), 1, "{label}: 나누지 않는다");
    let (page, _, bottom, body_bottom) = tables[0];
    assert_eq!(page, 1, "{label}: 다음 쪽으로 옮긴다");
    assert!(
        bottom <= body_bottom + 0.5,
        "{label}: 쪽 아래로 넘치지 않는다"
    );
}

#[test]
fn none_table_that_does_not_fit_moves_to_the_next_page() {
    let mut doc = document_with_table_near_page_bottom();
    assert_moved_whole_to_second_page(&doc, "편집 중");
    let saved = doc.export_hwpx_native().unwrap();
    let reopened = DocumentCore::from_bytes(&saved).unwrap();
    assert_moved_whole_to_second_page(&reopened, "저장 줄 없이 다시 연 문서");
}
