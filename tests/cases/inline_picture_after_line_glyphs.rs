//! 대체 글리프로 그리는 문자도 원본 문자의 전진 폭으로 재서, 뒤따르는 글자취급 그림이
//! 제자리에 놓인다. samples/hwp3-sample11-hwpx.hwpx 머리말: 선 문자 85자(0.5em) + 그림.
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
fn header_picture_follows_the_line_glyphs_inside_the_page() {
    let bytes = include_bytes!("../../samples/hwp3-sample11-hwpx.hwpx");
    let doc = DocumentCore::from_bytes(bytes).unwrap();
    let tree = doc.build_page_render_tree(4).unwrap();
    let header = find(&tree.root, &|kind| matches!(kind, Kind::Header)).unwrap();
    let picture = find(header, &|kind| matches!(kind, Kind::Image(_))).unwrap();
    let right = picture.bbox.x + picture.bbox.width;
    let header_right = header.bbox.x + header.bbox.width;
    assert!(
        right <= header_right + 0.5,
        "picture right {right}, header right {header_right}"
    );
}
