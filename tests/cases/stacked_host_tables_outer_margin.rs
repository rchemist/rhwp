//! 글 있는 호스트 한 줄에 쌓인 문단 기준 자리차지 표 사이는 앞 표의 바깥 아래 여백 +
//! 다음 표의 바깥 위 여백이다(호스트 줄간격이 아니다). 입력은 작은 합성 HWPX 를
//! 메모리에서 고쳐 만든다. 한/글 Print 근거는 samples/issue6312/tab_host_own_line.hwpx 1쪽.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{BoundingBox, RenderNode, RenderNodeType as Kind};
use std::io::{Cursor, Read, Write};

const BASE: &[u8] = include_bytes!("../../samples/issue10147/vert-pair-none.hwpx");
const MARGIN: u32 = 283;

/// 첫 문단의 저장 줄. 없으면 적재가 줄을 만들며 뒤 저장 위치를 다시 잇는다.
const FIRST_LINE: &str = r#"<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>"#;

fn table(id: u32) -> String {
    format!(
        r#"<hp:tbl id="{id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="{MARGIN}" right="{MARGIN}" top="{MARGIN}" bottom="{MARGIN}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/><hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="{id}1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="3000"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>"#
    )
}

fn document() -> Vec<u8> {
    let mut source = zip::ZipArchive::new(Cursor::new(BASE)).expect("fixture ZIP");
    let mut output = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source.by_index(index).expect("fixture entry");
        let name = entry.name().expect("entry name").into_owned();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).expect("entry");
        if name == "Contents/section0.xml" {
            let xml = String::from_utf8(bytes).expect("section XML");
            let equation = xml.find("<hp:equation").expect("equation");
            let tail = xml.find("</hp:equation>").expect("equation end") + "</hp:equation>".len();
            let head = format!("{}{}", &xml[..equation], &xml[tail..]).replacen(
                "</hp:p>",
                &format!("{FIRST_LINE}</hp:p>"),
                1,
            );
            let host = format!(
                r#"<hp:p id="2" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">{}{}<hp:t>줄</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="8000" vertsize="1300" textheight="1300" baseline="1105" spacing="456" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p>"#,
                table(300),
                table(400)
            );
            bytes = head
                .replace("</hs:sec>", &format!("{host}</hs:sec>"))
                .into_bytes();
        }
        output
            .start_file(name, zip::write::SimpleFileOptions::default())
            .expect("start entry");
        output.write_all(&bytes).expect("write entry");
    }
    output.finish().expect("zip").into_inner()
}

fn tables(node: &RenderNode, found: &mut Vec<BoundingBox>) {
    if matches!(node.node_type, Kind::Table(_)) {
        found.push(node.bbox);
        return;
    }
    for child in &node.children {
        tables(child, found);
    }
}

#[test]
fn stacked_tables_keep_the_two_outer_margins_between_them() {
    let doc = DocumentCore::from_bytes(&document()).expect("document");
    let mut found = Vec::new();
    tables(
        &doc.build_page_render_tree(0).expect("page").root,
        &mut found,
    );
    assert_eq!(found.len(), 2, "{found:?}");
    let gap = found[1].y - (found[0].y + found[0].height);
    assert!(
        (gap - f64::from(2 * MARGIN) / 75.0).abs() < 0.5,
        "gap {gap}"
    );

    // 표 뒤 호스트 글줄은 마지막 표의 바깥 아래 여백 아래에서 시작한다.
    let page = doc.build_page_render_tree(0).expect("page");
    let line = line_top(&page.root, "줄").expect("host line");
    let expected = found[1].y + found[1].height + f64::from(MARGIN) / 75.0;
    assert!(
        (line - expected).abs() < 0.5,
        "line {line}, expected {expected}"
    );
}

fn line_top(node: &RenderNode, needle: &str) -> Option<f64> {
    // 표 칸 안의 글줄은 건너뛴다.
    if matches!(node.node_type, Kind::Table(_)) {
        return None;
    }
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
