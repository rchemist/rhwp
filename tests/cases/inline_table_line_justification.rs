//! 양쪽 정렬 문단에서 글자취급 표가 든 저장 글줄도 남는 폭을 공백에 나눈다.
//! 합성 표본 samples/tac-case-004.hwp: 첫 줄은 글자 · 2행 2열 표 · "  4 " 순서다.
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
fn line_with_inline_table_reaches_the_right_margin() {
    let bytes = include_bytes!("../../samples/tac-case-004.hwp");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(0).unwrap();
    let mut nodes = vec![];
    collect(&tree.root, &mut nodes);
    let column = nodes
        .iter()
        .find(|node| matches!(node.node_type, Kind::Column(_)))
        .unwrap();
    let (x, run) = nodes
        .iter()
        .find_map(|node| match &node.node_type {
            Kind::TextRun(run) if run.para_index == Some(1) && run.text == "4 " => {
                Some((node.bbox.x, run))
            }
            _ => None,
        })
        .unwrap();
    // 말미 공백은 정렬 폭이 아니므로 마지막 글자의 끝이 오른쪽 여백이다.
    let visible_right = x + run.layout_positions.as_ref().unwrap()[1];
    let column_right = column.bbox.x + column.bbox.width;
    assert!(
        (visible_right - column_right).abs() < 1.0,
        "visible right {visible_right}, column right {column_right}"
    );
}

/// 저장 줄 경계에 걸린 표도 조판이 그리는 줄에서 폭을 차지한다. 그렇지 않으면 공백이
/// 표의 자리까지 늘어나 표가 다음 줄의 글자 위로 밀린다.
#[test]
fn inline_table_at_a_line_boundary_stays_on_its_line() {
    let bytes = include_bytes!("../../samples/issue6284/child_policy_top_caption_charts.hwpx");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    for (page, paragraph) in [(26, 614), (27, 631)] {
        let tree = doc.build_page_render_tree(page).unwrap();
        let mut nodes = vec![];
        collect(&tree.root, &mut nodes);
        let text_top = nodes
            .iter()
            .find_map(|node| match &node.node_type {
                Kind::TextRun(run) if run.para_index == Some(paragraph) => Some(node.bbox.y),
                _ => None,
            })
            .unwrap();
        let table_top = nodes
            .iter()
            .find_map(|node| match &node.node_type {
                Kind::Table(table) if table.para_index == Some(paragraph) => Some(node.bbox.y),
                _ => None,
            })
            .unwrap();
        assert!(
            (table_top - text_top).abs() < 1.0,
            "pi={paragraph}: table top {table_top}, line top {text_top}"
        );
    }
}
