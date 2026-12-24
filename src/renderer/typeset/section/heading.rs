//! 구역 문단 처리의 keep_heading_with_following_block 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::typeset::{
    Control, MeasuredTable, PageItem, Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};

/// 저장 쪽 경계의 증거는 재조판 누적 좌표와 섞지 않는다.
/// 줄 수·내용·셀 배치가 바뀐 원본 스냅샷은 현재 줄의 위치 증거가 아니다.
fn stored_row_position(paragraph: &Paragraph, row: usize) -> Option<i32> {
    if paragraph.stored_text_partition_is_dirty()
        || paragraph.cell_format_vpos_dirty
        // 현재 줄 구성의 공백/개체 원장은 파생 기하의 출처다. 유효한 새 줄도
        // 원본이 기록한 쪽 경계의 독립 증거로 다시 해석하지 않는다.
        || !paragraph.layout_space_metrics.is_empty()
        || paragraph.layout_object_projection
        || paragraph
            .line_segs
            .iter()
            .any(super::super::is_synthetic_line_seg)
    {
        return None;
    }
    let line = paragraph.line_segs.get(row)?;
    match &paragraph.source_line_seg_vertical_pos {
        Some(source) if source.len() == paragraph.line_segs.len() => source.get(row).copied(),
        Some(_) => None,
        None => Some(line.vertical_pos),
    }
}

fn page_first_paragraph(items: &[PageItem]) -> Option<usize> {
    items.iter().find_map(|item| match item {
        PageItem::FullParagraph { para_index }
        | PageItem::PartialParagraph { para_index, .. }
        | PageItem::Table { para_index, .. }
        | PageItem::PartialTable {
            para_index,
            is_continuation: false,
            ..
        }
        | PageItem::Shape { para_index, .. } => Some(*para_index),
        // A continued table host's coordinates belong to the preceding page.
        PageItem::PartialTable {
            is_continuation: true,
            ..
        }
        | PageItem::EndnoteSeparator { .. } => None,
    })
}

impl TypesetEngine {
    pub(crate) fn plain_text_edit_keeps_heading_geometry(
        paragraphs: &[Paragraph],
        para_index: usize,
        items: &[PageItem],
        body_height: f64,
        dpi: f64,
    ) -> bool {
        let para = &paragraphs[para_index];
        let last = para.line_segs.len() - 1;
        let Some(y) = stored_row_position(para, last) else {
            return true;
        };
        let Some(first) = page_first_paragraph(items) else {
            return false;
        };
        // Reflow replaces the saved provenance even when the row is unchanged.
        // An authored first row can be the page-origin witness for later items.
        if first == para_index {
            return false;
        }
        let Some(top) = paragraphs
            .get(first)
            .and_then(|p| stored_row_position(p, 0))
        else {
            return true;
        };
        let height = crate::renderer::px_to_hwpunit(body_height, dpi);
        y.saturating_add(para.line_segs[last].line_height)
            <= top.saturating_add(height).saturating_add(283)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn keep_heading_with_following_block(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
    ) {
        match self.keep_heading_with_following_block_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(super) fn keep_heading_with_following_block_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        // [Task #404] heading-orphan 패턴 보정 (vpos 기반).
        // 현재 paragraph 가 누적 height 로는 fit 하지만 HWP vpos 기준 페이지 한계를
        // 넘고, 다음 substantial block(Table/Shape/큰 paragraph)이 잔여 영역에 들어
        // 가지 않을 때 → 현재 paragraph 를 다음 페이지로 push 하여 heading + 후속
        // 블록을 같은 페이지에 배치.
        //
        // 조건 (모두 AND):
        //   A) current_items 비어있지 않음 (페이지 첫 item 자기참조 회피)
        //   B) 단일 단 + wrap-around zone 아님 (multi-column / wrap 의미 차이 회피)
        //   C) 누적 height 로 fit
        //   D) vpos overflow > 1mm (283 HU)
        //   E) 다음 paragraph 의 height 가 substantial (>30px ≈ 8mm) AND 잔여 영역에
        //      들어가지 않음
        //
        // Stage 1 진단 로그 분석으로 false positive 41건 → 1건(pi=83)으로 축소.
        // page_top_vpos 는 current_items 의 첫 item para_index 를 통해 즉시 계산
        // (TypesetState 필드 추적은 typeset_paragraph 내부 페이지 flush 와 동기 안 됨).
        let _: () = if !st.current_items.is_empty() && st.wrap_around_cs < 0 && st.col_count == 1 {
            let page_first_para_idx = page_first_paragraph(&st.current_items);
            let page_top_vpos_opt = page_first_para_idx
                .and_then(|pi| paragraphs.get(pi))
                .and_then(|paragraph| stored_row_position(paragraph, 0));
            if let Some(page_top_vpos) = page_top_vpos_opt {
                let Some(last_index) = para.line_segs.len().checked_sub(1) else {
                    return Ok(());
                };
                let Some(last_vpos) = stored_row_position(para, last_index) else {
                    return Ok(());
                };
                let body_h_hu =
                    crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
                let para_h_px: f64 = para
                    .line_segs
                    .iter()
                    .map(|s| {
                        crate::renderer::hwpunit_to_px(
                            s.line_height.saturating_add(s.line_spacing),
                            self.dpi,
                        )
                    })
                    .sum();
                // [Task #643] vpos_end 는 마지막 줄의 bottom (vpos + lh) 기준.
                // para_h_px 누적은 트레일링 line_spacing 까지 포함하여 ~10-12 HU 과대.
                // HWP 가 페이지 끝에서 트레일링 ls 를 고려하지 않고 lh 만 fit 검사하는
                // 시멘틱 정합 (pi=39 page 3 fits 케이스).
                // 손상 입력의 거대한 vpos/height 로 i32 덧셈이 오버플로(패닉)하지
                // 않도록 saturating — 정상값에선 동일, 손상값은 i32::MAX 로 포화.
                let vpos_end = last_vpos.saturating_add(para.line_segs[last_index].line_height);
                let page_bottom_vpos = page_top_vpos.saturating_add(body_h_hu);

                let avail = st.available_height();
                let current_fits = st.current_height + para_h_px <= avail;
                let vpos_overflow = vpos_end > page_bottom_vpos + 283; // 1mm 안전여유

                let next_h_px: f64 = paragraphs
                    .get(para_idx + 1)
                    .map(|p| {
                        p.line_segs
                            .iter()
                            .map(|s| {
                                crate::renderer::hwpunit_to_px(
                                    s.line_height.saturating_add(s.line_spacing),
                                    self.dpi,
                                )
                            })
                            .sum::<f64>()
                    })
                    .unwrap_or(0.0);
                let next_substantial = next_h_px > 30.0;
                let next_doesnt_fit = st.current_height + para_h_px + next_h_px > avail;

                if current_fits && vpos_overflow && next_substantial && next_doesnt_fit {
                    st.advance_column_or_new_page_with_storage(storage)?;
                }
            }
        };
        Ok(())
    }
}

/// 「다음 문단과 함께」 판단에서 한 번에 묶어 보는 문단 수의 상한.
/// 제목이 몇 단계 이어진 경우만 다루며, 긴 연쇄는 한 쪽에 들어가지 않으므로 더 보지 않는다.
const KEEP_WITH_NEXT_CHAIN_LIMIT: usize = 8;

fn line_heights_px(paragraph: &Paragraph, dpi: f64) -> f64 {
    paragraph
        .line_segs
        .iter()
        .map(|s| crate::renderer::hwpunit_to_px(s.line_height.saturating_add(s.line_spacing), dpi))
        .sum()
}

impl TypesetEngine {
    /// 문단이 차지하는 높이(px). 블록 표 문단은 측정한 표 높이, 글 문단은 줄 높이 합이다.
    /// `first_unit` 이면 다음 쪽으로 넘기지 않고 이 쪽에 함께 있어야 하는 첫 단위만 센다
    /// (글 문단은 첫 줄, 나눌 수 있는 표는 첫 행, 나누지 않는 표는 표 전체).
    fn keep_with_next_unit_px(
        &self,
        paragraphs: &[Paragraph],
        index: usize,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        measured_tables: &[crate::renderer::height_measurer::MeasuredTable],
        first_unit: bool,
    ) -> f64 {
        let paragraph = &paragraphs[index];
        let style = styles.para_styles.get(paragraph.para_shape_id as usize);
        let before = style.map_or(0.0, |s| s.spacing_before);
        let after = style.map_or(0.0, |s| s.spacing_after);
        // 글자처럼 취급 표는 한 줄이라 나눌 수 없고, 블록 표는 「나누지 않음」일 때만 통째로 센다.
        let table = paragraph
            .controls
            .iter()
            .enumerate()
            .find_map(|(ci, c)| match c {
                crate::model::control::Control::Table(t) => measured_tables
                    .iter()
                    .find(|m| m.para_index == index && m.control_index == ci)
                    .map(|m| (t, m)),
                _ => None,
            });
        if let Some((table, measured)) = table {
            let whole = table.common.treat_as_char
                || table.page_break == crate::model::table::TablePageBreak::None;
            let height = if first_unit && !whole {
                measured
                    .row_heights
                    .first()
                    .copied()
                    .unwrap_or(measured.total_height)
            } else {
                measured.total_height
            };
            return before + height + if first_unit { 0.0 } else { after };
        }
        if first_unit {
            before
                + paragraph.line_segs.first().map_or(0.0, |s| {
                    crate::renderer::hwpunit_to_px(s.line_height, self.dpi)
                })
        } else {
            before + line_heights_px(paragraph, self.dpi) + after
        }
    }

    /// [#8521] 문단 모양의 「다음 문단과 함께」(keep_with_next).
    ///
    /// 이 문단(과 같은 설정으로 이어진 문단들)과 다음 문단의 첫 단위가 남은 영역에 함께
    /// 들어가지 않으면 이 문단을 다음 쪽(단)으로 넘긴다. 새 쪽에서도 함께 들어가지 않으면
    /// 넘겨도 떨어지므로 넘기지 않는다.
    ///
    /// 저장 줄 위치가 없는 문단(직접 조판한 문단)에만 쓴다. 한/글이 저장한 문단은 이 설정을
    /// 반영한 쪽 위치를 이미 갖고 있고, 그 증거는 [`Self::keep_heading_with_following_block_with_storage`]
    /// 가 쓴다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn keep_with_next_unstored_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        measured_tables: &[crate::renderer::height_measurer::MeasuredTable],
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.current_items.is_empty() || st.wrap_around_cs >= 0 || st.col_count != 1 {
            return Ok(());
        }
        let keeps = |p: &Paragraph| {
            styles
                .para_styles
                .get(p.para_shape_id as usize)
                .is_some_and(|s| s.keep_with_next)
        };
        if !keeps(para) {
            return Ok(());
        }
        let stored =
            |p: &Paragraph| (0..p.line_segs.len()).any(|row| stored_row_position(p, row).is_some());
        if stored(para) {
            return Ok(());
        }
        // 다음 문단이 쪽·구역 나누기로 시작하면 어차피 다음 쪽에 놓이므로 함께 둘 대상이 없다.
        let breaks_before = |p: &Paragraph| {
            matches!(
                p.column_type,
                crate::model::paragraph::ColumnBreakType::Page
                    | crate::model::paragraph::ColumnBreakType::Section
            ) || styles
                .para_styles
                .get(p.para_shape_id as usize)
                .is_some_and(|s| s.page_break_before)
        };
        let mut need = 0.0;
        let mut index = para_idx;
        while index < paragraphs.len() {
            if index > para_idx && breaks_before(&paragraphs[index]) {
                return Ok(());
            }
            let chained = index == para_idx
                || (keeps(&paragraphs[index]) && index - para_idx < KEEP_WITH_NEXT_CHAIN_LIMIT);
            if chained && index + 1 < paragraphs.len() {
                need +=
                    self.keep_with_next_unit_px(paragraphs, index, styles, measured_tables, false);
                index += 1;
                continue;
            }
            need += self.keep_with_next_unit_px(
                paragraphs,
                index,
                styles,
                measured_tables,
                index != para_idx,
            );
            break;
        }
        let fits_here = st.current_height + need <= st.available_height();
        let fits_fresh = need <= st.base_available_height();
        if !fits_here && fits_fresh {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        Ok(())
    }
}

/// 한 무리로 따라가는 '다음 문단과 함께' 문단의 상한. 쪽보다 긴 무리는 어차피 나뉜다.
const MAX_KEPT_PARAGRAPHS: usize = 8;

impl TypesetEngine {
    /// 문단 모양 '다음 문단과 함께' — 이 문단(과 이어지는 같은 속성의 문단)이 다음 문단의
    /// 첫 줄(표면 첫 행)과 같은 단에 들어가지 못하면 이 문단부터 다음 단·쪽으로 넘긴다.
    ///
    /// 저장 줄 위치가 쪽 안에서 두 문단을 이어 놓았으면(한/글이 함께 두었다) 손대지 않는다.
    /// 편집해 다시 짠 줄은 쪽 끝을 넘어 누적되므로 그 증거가 되지 않는다.
    pub(super) fn keep_with_next_paragraph_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.current_items.is_empty() || st.wrap_around_cs >= 0 {
            return Ok(());
        }
        let style = |p: &Paragraph| styles.para_styles.get(p.para_shape_id as usize);
        let keeps = |p: &Paragraph| style(p).is_some_and(|s| s.keep_with_next);
        // 줄 위치 없는 문단(위치 없이 저장된 HWPX, 새로 쓴 글)은 줄 나눔 결과에서 높이를 읽는다.
        // line_segs 가 비면 높이가 0 이라 제목 뒤 글이 들어갈 자리를 0 으로 잡아 제목만 남았다.
        let lines_px = |index: usize, take: usize| -> f64 {
            let Some(p) = paragraphs.get(index) else {
                return 0.0;
            };
            if !p.line_segs.is_empty() {
                return p
                    .line_segs
                    .iter()
                    .take(take)
                    .map(|seg| {
                        crate::renderer::hwpunit_to_px(
                            seg.line_height.saturating_add(seg.line_spacing),
                            self.dpi,
                        )
                    })
                    .sum();
            }
            let col_w = st
                .layout
                .column_areas
                .get(st.current_column as usize)
                .map_or(st.layout.body_area.width, |a| a.width);
            let formatted = self.format_paragraph(p, composed.get(index), styles, Some(col_w));
            formatted
                .line_heights
                .iter()
                .zip(&formatted.line_spacings)
                .take(take)
                .map(|(height, spacing)| height + spacing)
                .sum()
        };
        let Some(first) = paragraphs.get(para_idx).filter(|p| keeps(p)) else {
            return Ok(());
        };
        // 무리의 첫 문단에서 한 번만 판단한다.
        if para_idx > 0 && keeps(&paragraphs[para_idx - 1]) {
            return Ok(());
        }

        let mut kept_px = 0.0;
        let mut index = para_idx;
        while let Some(p) = paragraphs.get(index).filter(|p| keeps(p)) {
            if index - para_idx >= MAX_KEPT_PARAGRAPHS {
                return Ok(());
            }
            let (before, after) =
                style(p).map_or((0.0, 0.0), |s| (s.spacing_before, s.spacing_after));
            kept_px += before + after + lines_px(index, usize::MAX);
            index += 1;
        }
        let Some(next) = paragraphs.get(index) else {
            return Ok(());
        };
        let next_style = style(next);
        if next_style.is_some_and(|s| s.page_break_before)
            || matches!(
                next.column_type,
                crate::model::paragraph::ColumnBreakType::Page
                    | crate::model::paragraph::ColumnBreakType::Section
            )
        {
            return Ok(());
        }

        let body_h_hu = crate::renderer::px_to_hwpunit(st.layout.body_area.height, self.dpi);
        if let (Some(first_vpos), Some(next_vpos)) =
            (stored_row_position(first, 0), stored_row_position(next, 0))
        {
            let next_height = next.line_segs.first().map_or(0, |seg| seg.line_height);
            if next_vpos > first_vpos && next_vpos.saturating_add(next_height) <= body_h_hu {
                return Ok(());
            }
        }

        // 뒤 문단에서 꼭 같이 있어야 하는 만큼: 표는 첫 행, 글은 첫 줄(외톨이 줄 보호면 두 줄).
        let first_row_px = next
            .controls
            .iter()
            .position(|c| matches!(c, Control::Table(_)))
            .and_then(|control| {
                measured_tables
                    .iter()
                    .find(|t| t.para_index == index && t.control_index == control)
            })
            .and_then(|t| t.row_heights.first().copied());
        let lines = if next_style.is_some_and(|s| s.widow_orphan) {
            2
        } else {
            1
        };
        let follow_px = next_style.map_or(0.0, |s| s.spacing_before)
            + first_row_px.unwrap_or_else(|| lines_px(index, lines));

        let available = st.available_height();
        // 떠 있는 표(글자처럼 취급하지 않는 표)는 흐름 높이를 올리지 않고 띠로만 남는다. 다음 문단은
        // 그 띠 아래에서 시작하므로, 제목 바로 앞이 그런 표이면 제목은 표 아래에서 놓인다.
        // 표를 빼고 재면 제목이 쪽 끝에 들어가는 것으로 보여 제목만 남았다.
        let mut current = st.current_height;
        for zone in &st.visible_float_exclusions {
            if current + 0.5 >= zone.top && current < zone.bottom {
                current = zone.bottom;
            }
        }
        // 제목이 이 쪽에 시작조차 못 하면 보통의 쪽 나눔이 처리하고, 새 단에도 안 들어갈 무리는 넘기지 않는다.
        if current < available
            && current + kept_px + follow_px > available
            && kept_px + follow_px <= available
        {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        Ok(())
    }
}
