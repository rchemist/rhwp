//! 1×1 RowBreak 표의 개체 높이가 첫 조각이고 다음 문단의 저장 위치가
//! `셀 높이 - 개체 높이 + 바깥 위아래 여백` 인 새 쪽이면, 다음 쪽 머리에 남은 높이의
//! 빈 칸 상자를 그린다. 입력은 작은 합성 HWPX 를 메모리에서 고쳐 만든다.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{BoundingBox, RenderNode, RenderNodeType as Kind};
use std::io::{Cursor, Read, Write};

const BASE: &[u8] = include_bytes!("../../samples/issue10147/vert-pair-none.hwpx");
const OBJECT_HEIGHT: u32 = 8464;
const CELL_HEIGHT: u32 = 11753;
const MARGIN: u32 = 141;

/// 첫 문단의 저장 줄. 없으면 적재가 줄을 만들며 뒤 저장 위치를 다시 잇는다.
const FIRST_LINE: &str = r#"<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>"#;

fn line(vertpos: u32, height: u32, width: u32) -> String {
    format!(
        r#"<hp:linesegarray><hp:lineseg textpos="0" vertpos="{vertpos}" vertsize="{height}" textheight="{height}" baseline="{}" spacing="600" horzpos="0" horzsize="{width}" flags="393216"/></hp:linesegarray>"#,
        height * 85 / 100
    )
}

fn paragraph(id: u32, run: &str, lines: String) -> String {
    format!(
        r#"<hp:p id="{id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">{run}</hp:run>{lines}</hp:p>"#
    )
}

fn document(next_vertpos: u32) -> Vec<u8> {
    let cell = paragraph(3, "<hp:t>칸 안의 한 줄</hp:t>", line(0, 1000, 46604));
    let table = format!(
        r#"<hp:tbl id="300" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="{OBJECT_HEIGHT}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="{MARGIN}" right="{MARGIN}" top="{MARGIN}" bottom="{MARGIN}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/><hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">{cell}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="{CELL_HEIGHT}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>"#
    );

    let mut source = zip::ZipArchive::new(Cursor::new(BASE)).expect("fixture ZIP");
    let mut output = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source.by_index(index).expect("fixture entry");
        let name = entry.name().expect("entry name").into_owned();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).expect("entry");
        if name == "Contents/section0.xml" {
            let xml = String::from_utf8(bytes).expect("section XML");
            // 첫 문단은 구역·단 정의만 남기고 수식을 지운다.
            let equation = xml.find("<hp:equation").expect("equation");
            let tail = xml.find("</hp:equation>").expect("equation end") + "</hp:equation>".len();
            let head = format!("{}{}", &xml[..equation], &xml[tail..]).replacen(
                "</hp:p>",
                &format!("{FIRST_LINE}</hp:p>"),
                1,
            );
            let body = [
                paragraph(2, &table, line(60000, 1200, 0)),
                paragraph(
                    4,
                    "<hp:t>다음 쪽 첫 줄</hp:t>",
                    line(next_vertpos, 1200, 42520),
                ),
            ]
            .concat();
            bytes = head
                .replace("</hs:sec>", &format!("{body}</hs:sec>"))
                .into_bytes();
        }
        output
            .start_file(name, zip::write::SimpleFileOptions::default())
            .expect("start entry");
        output.write_all(&bytes).expect("write entry");
    }
    output.finish().expect("zip").into_inner()
}

fn tables(node: &RenderNode, found: &mut Vec<(BoundingBox, bool)>) {
    if matches!(node.node_type, Kind::Table(_)) {
        found.push((node.bbox, has_text(node)));
    }
    for child in &node.children {
        tables(child, found);
    }
}

fn has_text(node: &RenderNode) -> bool {
    matches!(&node.node_type, Kind::TextRun(run) if !run.text.trim().is_empty())
        || node.children.iter().any(has_text)
}

fn page_tables(doc: &DocumentCore, page: u32) -> Vec<(BoundingBox, bool)> {
    let mut found = Vec::new();
    tables(
        &doc.build_page_render_tree(page).expect("page").root,
        &mut found,
    );
    found
}

fn line_top(node: &RenderNode, needle: &str) -> Option<f64> {
    if matches!(node.node_type, Kind::TextLine(_))
        && node.children.iter().any(
            |child| matches!(&child.node_type, Kind::TextRun(run) if run.text.contains(needle)),
        )
    {
        return Some(node.bbox.y);
    }
    node.children
        .iter()
        .find_map(|child| line_top(child, needle))
}

fn body_top(node: &RenderNode) -> Option<f64> {
    if matches!(node.node_type, Kind::Body { .. }) {
        return Some(node.bbox.y);
    }
    node.children.iter().find_map(body_top)
}

const fn px(hwpunit: u32) -> f64 {
    hwpunit as f64 / 75.0
}

#[test]
fn stored_tail_opens_an_empty_box_on_the_next_page() {
    let next = CELL_HEIGHT - OBJECT_HEIGHT + 2 * MARGIN;
    let doc = DocumentCore::from_bytes(&document(next)).expect("document");
    let first = page_tables(&doc, 0);
    assert_eq!(first.len(), 1, "first page tables: {first:?}");
    assert!(
        (first[0].0.height - px(OBJECT_HEIGHT)).abs() < 0.5,
        "{first:?}"
    );
    assert!(first[0].1, "the first fragment keeps the cell text");

    let second = page_tables(&doc, 1);
    assert_eq!(second.len(), 1, "second page tables: {second:?}");
    let (bbox, text) = second[0];
    assert!(
        (bbox.height - px(CELL_HEIGHT - OBJECT_HEIGHT)).abs() < 0.5,
        "{bbox:?}"
    );
    assert!(!text, "the continuation box is empty");

    // 다음 문단은 상자 아래 저장 위치에서 이어지고 쪽을 한 번 더 넘기지 않는다.
    assert_eq!(doc.page_count(), 2);
    let page = doc.build_page_render_tree(1).expect("second page");
    let line = line_top(&page.root, "다음").expect("next paragraph on the second page");
    let body = body_top(&page.root).expect("body");
    assert!(
        (line - body - px(next)).abs() < 0.5,
        "line {line}, body {body}"
    );
}

#[test]
fn no_empty_box_without_the_stored_signature() {
    let next = CELL_HEIGHT - OBJECT_HEIGHT + 2 * MARGIN + 500;
    let doc = DocumentCore::from_bytes(&document(next)).expect("document");
    for page in 1..doc.page_count() {
        assert!(page_tables(&doc, page).is_empty(), "page {page}");
    }
}
