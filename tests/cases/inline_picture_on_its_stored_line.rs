//! 글 없는 문단의 저장 줄이 둘이면, 글자 크기의 구역 정의 줄이 아니라 개체를 담는 줄에
//! 글자취급 그림을 놓는다. samples/issue6928: 첫 쪽 머리 그림의 윗변은 한글 인쇄본과 같이
//! 본문 윗변 아래다.
#![cfg(not(target_arch = "wasm32"))]
use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};

fn find<'a>(node: &'a RenderNode, matches: &dyn Fn(&Kind) -> bool) -> Option<&'a RenderNode> {
    if matches(&node.node_type) {
        return Some(node);
    }
    node.children.iter().find_map(|child| find(child, matches))
}

#[test]
fn picture_sits_on_the_line_that_holds_it() {
    let bytes =
        include_bytes!("../../samples/issue6928/148769979_274 반도체포럼 개최(이귀남 최종).hwp");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(0).unwrap();
    let body = find(&tree.root, &|kind| matches!(kind, Kind::Body { .. })).unwrap();
    let picture = find(body, &|kind| matches!(kind, Kind::Image(_))).unwrap();
    assert!(
        picture.bbox.y >= body.bbox.y - 0.5,
        "picture top {}, body top {}",
        picture.bbox.y,
        body.bbox.y
    );
}
