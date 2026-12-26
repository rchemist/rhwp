//! 저장 줄이 구역 누적 좌표여도, 앞 문단 끝 + 문단 위 간격이 저장 첫 줄과 닫히면
//! 쪽 맨 위로 넘어간 글자처럼 표는 그 위 간격 아래에 놓인다. 앞 문단 줄간격이
//! 음수(비율 100% 미만)여도 같다. 입력은 작은 합성 HWPX 를 메모리에서 고쳐 만든다.
#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::renderer::render_tree::{RenderNode, RenderNodeType as Kind};
use std::io::{Cursor, Read, Write};

const BASE: &[u8] = include_bytes!("../../samples/issue10147/vert-pair-none.hwpx");
const MARGIN: i32 = 141;
const BEFORE: i32 = 300;

/// 첫 문단의 저장 줄. 없으면 적재가 줄을 만들며 뒤 저장 위치를 다시 잇는다.
const FIRST_LINE: &str = r#"<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>"#;

fn host(id: u32, shape: u32, height: i32, vertpos: i32, spacing: i32) -> String {
    let line = height + 2 * MARGIN;
    format!(
        r#"<hp:p id="{id}" paraPrIDRef="{shape}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl id="{id}0" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="{height}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="{MARGIN}" right="{MARGIN}" top="{MARGIN}" bottom="{MARGIN}"/><hp:inMargin left="510" right="510" top="141" bottom="141"/><hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="{id}1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="{height}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="{vertpos}" vertsize="{line}" textheight="{line}" baseline="{}" spacing="{spacing}" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p>"#,
        line * 85 / 100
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
        if name == "Contents/header.xml" {
            let xml = String::from_utf8(bytes).expect("header XML");
            let start = xml.find("<hh:paraPr id=\"0\"").expect("paraPr");
            let end = xml.find("</hh:paraPr>").expect("paraPr end") + "</hh:paraPr>".len();
            // 문단 위 간격 300HU 문단 모양을 하나 더한다(HwpUnitChar 값과 2배 기본값).
            let spaced = xml[start..end]
                .replace("<hh:paraPr id=\"0\"", "<hh:paraPr id=\"1\"")
                .replacen("<hc:prev value=\"0\"", "<hc:prev value=\"300\"", 1);
            let at = spaced.find("<hp:default>").expect("default case");
            let spaced = format!(
                "{}{}",
                &spaced[..at],
                spaced[at..].replacen("<hc:prev value=\"0\"", "<hc:prev value=\"600\"", 1)
            );
            bytes = format!("{}{spaced}{}", &xml[..end], &xml[end..])
                .replace(
                    "<hh:paraProperties itemCnt=\"1\"",
                    "<hh:paraProperties itemCnt=\"2\"",
                )
                .into_bytes();
        } else if name == "Contents/section0.xml" {
            let xml = String::from_utf8(bytes).expect("section XML");
            let equation = xml.find("<hp:equation").expect("equation");
            let tail = xml.find("</hp:equation>").expect("equation end") + "</hp:equation>".len();
            let head = format!("{}{}", &xml[..equation], &xml[tail..]).replacen(
                "</hp:p>",
                &format!("{FIRST_LINE}</hp:p>"),
                1,
            );
            // 첫 표가 첫 쪽을 거의 채우고, 둘째 표는 다음 쪽 맨 위로 간다.
            let (first_top, first, gap) = (2000, 55000, -120);
            let second_top = first_top + first + 2 * MARGIN + gap + BEFORE;
            let body = [
                host(2, 0, first, first_top, gap),
                host(3, 1, 20000, second_top, 600),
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

fn top_of(node: &RenderNode, wanted: fn(&Kind) -> bool) -> Option<f64> {
    if wanted(&node.node_type) {
        return Some(node.bbox.y);
    }
    node.children.iter().find_map(|child| top_of(child, wanted))
}

#[test]
fn page_top_table_keeps_the_stored_space_before() {
    let doc = DocumentCore::from_bytes(&document()).expect("document");
    let page = doc.build_page_render_tree(1).expect("second page");
    let body = top_of(&page.root, |kind| matches!(kind, Kind::Body { .. })).expect("body");
    let table = top_of(&page.root, |kind| matches!(kind, Kind::Table(_))).expect("table");
    let expected = body + f64::from(MARGIN + BEFORE) / 75.0;
    assert!(
        (table - expected).abs() < 0.5,
        "table {table}, expected {expected}"
    );
}
