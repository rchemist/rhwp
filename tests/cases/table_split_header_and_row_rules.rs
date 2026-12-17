//! 쪽을 넘어 나뉘는 표: 머리 행만 쪽 아래에 홀로 남지 않고, 행이 한 쪽에 들어가면 셀 한가운데서 나뉘지 않는다.
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType};
use rhwp::wasm_api::HwpDocument;
use std::collections::BTreeSet;

fn walk<'a>(node: &'a RenderNode, nodes: &mut Vec<&'a RenderNode>) {
    nodes.push(node);
    for child in &node.children {
        walk(child, nodes);
    }
}

/// 빈 줄 `filler`개 뒤에 6행 2열 표(머리 행 + 본문 5행, 칸마다 두 줄)를 만든다.
fn document(filler: usize, page_break: u8, header: bool) -> HwpDocument {
    let mut doc = HwpDocument::create_empty();
    doc.create_blank_document_native().unwrap();
    for paragraph in 0..filler {
        doc.split_paragraph_native(0, paragraph, 0, None).unwrap();
    }
    let created: serde_json::Value =
        serde_json::from_str(&doc.create_table_native(0, filler, 0, 6, 2).unwrap()).unwrap();
    let para = created["paraIdx"].as_u64().unwrap() as usize;
    let control = created["controlIdx"].as_u64().unwrap() as usize;
    for cell in 0..12 {
        doc.insert_text_in_cell_native(0, para, control, cell, 0, 0, "칸")
            .unwrap();
        doc.split_paragraph_in_cell_native(0, para, control, cell, 0, 1, None)
            .unwrap();
        doc.insert_text_in_cell_native(0, para, control, cell, 1, 0, "둘째 줄")
            .unwrap();
    }
    doc.set_table_properties_native(
        0,
        para,
        control,
        &format!(
            "{{\"pageBreak\":{page_break},\"repeatHeader\":{header},\"restrictInPage\":true}}"
        ),
    )
    .unwrap();
    if header {
        for cell in 0..2 {
            doc.set_cell_properties_native(0, para, control, cell, "{\"isHeader\":true}")
                .unwrap();
        }
    }
    doc
}

/// 쪽마다 그 쪽에 그려진 표의 행 번호 집합.
fn rows_per_page(core: &DocumentCore) -> Vec<BTreeSet<u16>> {
    let mut pages = Vec::new();
    for page in 0..core.page_count() {
        let tree = core.build_page_render_tree(page).unwrap();
        let mut nodes = Vec::new();
        walk(&tree.root, &mut nodes);
        let mut rows = BTreeSet::new();
        for node in &nodes {
            if let RenderNodeType::TableCell(cell) = &node.node_type {
                rows.insert(cell.row);
            }
        }
        pages.push(rows);
    }
    pages
}

/// 머리 행만 그려진 쪽이 있는가(머리 행 되풀이는 본문 행과 함께만 그려진다).
fn header_alone(pages: &[BTreeSet<u16>]) -> Option<usize> {
    pages
        .iter()
        .position(|rows| rows.len() == 1 && rows.contains(&0))
}

#[test]
fn header_row_never_stays_alone_at_page_bottom() {
    let mut split_seen = false;
    for filler in 25..45 {
        for page_break in [1u8, 2] {
            let doc = document(filler, page_break, true);
            let pages = rows_per_page(&doc);
            split_seen |= pages.iter().filter(|rows| !rows.is_empty()).count() > 1;
            assert_eq!(
                header_alone(&pages),
                None,
                "filler={filler} pageBreak={page_break}: 머리 행만 홀로 남는다 {pages:?}"
            );
        }
    }
    assert!(
        split_seen,
        "표가 쪽을 넘어 나뉘는 경우를 시험에 담아야 한다"
    );
}

#[test]
fn cell_break_table_keeps_each_row_on_one_page() {
    let mut split_seen = false;
    for filler in 25..45 {
        let doc = document(filler, 1, true);
        let pages = rows_per_page(&doc);
        let mut seen = BTreeSet::new();
        for rows in &pages {
            for row in rows.iter().filter(|row| **row != 0) {
                assert!(
                    seen.insert(*row),
                    "filler={filler}: {row}행이 두 쪽에 걸쳐 그려진다 {pages:?}"
                );
            }
        }
        split_seen |= pages.iter().filter(|rows| !rows.is_empty()).count() > 1;
    }
    assert!(split_seen);
}
