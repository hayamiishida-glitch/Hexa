use egui::{Color32, Rounding, Stroke, Visuals};

use crate::model::{AccentId, ThemeId};

#[derive(Clone, Copy)]
pub struct Palette {
    pub canvas: Color32,
    pub surface: Color32,
    pub elevated: Color32,
    pub sunken: Color32,
    pub border: Color32,
    pub border_strong: Color32,
    pub text: Color32,
    pub text_secondary: Color32,
    pub text_muted: Color32,
    pub accent: Color32,
    pub accent_contrast: Color32,
    pub meter_low: Color32,
    pub meter_mid: Color32,
    pub meter_high: Color32,
    pub rec: Color32,
    pub solo: Color32,
    pub mute: Color32,
}

pub fn accent_color(accent: AccentId) -> (Color32, Color32) {
    match accent {
        AccentId::Cyan => (Color32::from_rgb(50, 168, 194), Color32::from_rgb(8, 24, 29)),
        AccentId::Amber => (Color32::from_rgb(224, 159, 62), Color32::from_rgb(27, 18, 4)),
        AccentId::Emerald => (Color32::from_rgb(52, 179, 126), Color32::from_rgb(6, 27, 18)),
        AccentId::Coral => (Color32::from_rgb(224, 106, 90), Color32::from_rgb(30, 10, 7)),
        AccentId::Violet => (Color32::from_rgb(139, 123, 232), Color32::from_rgb(15, 11, 36)),
    }
}

pub fn build_palette(theme: ThemeId, accent_id: AccentId) -> Palette {
    let (accent, accent_contrast) = accent_color(accent_id);
    match theme {
        ThemeId::Graphite => Palette {
            canvas: Color32::from_rgb(18, 20, 24),
            surface: Color32::from_rgb(24, 27, 33),
            elevated: Color32::from_rgb(32, 36, 44),
            sunken: Color32::from_rgb(13, 15, 18),
            border: Color32::from_rgb(39, 43, 52),
            border_strong: Color32::from_rgb(55, 61, 74),
            text: Color32::from_rgb(236, 239, 244),
            text_secondary: Color32::from_rgb(162, 170, 184),
            text_muted: Color32::from_rgb(110, 118, 133),
            accent,
            accent_contrast,
            meter_low: Color32::from_rgb(43, 182, 115),
            meter_mid: Color32::from_rgb(229, 169, 60),
            meter_high: Color32::from_rgb(224, 82, 82),
            rec: Color32::from_rgb(229, 72, 77),
            solo: Color32::from_rgb(229, 169, 60),
            mute: Color32::from_rgb(91, 138, 240),
        },
        ThemeId::StudioLight => Palette {
            canvas: Color32::from_rgb(242, 244, 247),
            surface: Color32::from_rgb(255, 255, 255),
            elevated: Color32::from_rgb(247, 248, 250),
            sunken: Color32::from_rgb(231, 234, 240),
            border: Color32::from_rgb(221, 226, 234),
            border_strong: Color32::from_rgb(196, 203, 214),
            text: Color32::from_rgb(21, 24, 30),
            text_secondary: Color32::from_rgb(78, 86, 101),
            text_muted: Color32::from_rgb(120, 130, 148),
            accent,
            accent_contrast,
            meter_low: Color32::from_rgb(23, 155, 92),
            meter_mid: Color32::from_rgb(200, 137, 24),
            meter_high: Color32::from_rgb(211, 56, 62),
            rec: Color32::from_rgb(220, 53, 58),
            solo: Color32::from_rgb(200, 137, 24),
            mute: Color32::from_rgb(52, 104, 219),
        },
        ThemeId::WarmAnalog => Palette {
            canvas: Color32::from_rgb(22, 20, 18),
            surface: Color32::from_rgb(29, 26, 23),
            elevated: Color32::from_rgb(38, 34, 30),
            sunken: Color32::from_rgb(16, 14, 13),
            border: Color32::from_rgb(46, 41, 36),
            border_strong: Color32::from_rgb(65, 58, 51),
            text: Color32::from_rgb(239, 234, 227),
            text_secondary: Color32::from_rgb(177, 168, 157),
            text_muted: Color32::from_rgb(122, 113, 104),
            accent,
            accent_contrast,
            meter_low: Color32::from_rgb(78, 168, 119),
            meter_mid: Color32::from_rgb(223, 162, 58),
            meter_high: Color32::from_rgb(220, 85, 70),
            rec: Color32::from_rgb(223, 78, 66),
            solo: Color32::from_rgb(223, 162, 58),
            mute: Color32::from_rgb(108, 150, 201),
        },
        ThemeId::NordicSlate => Palette {
            canvas: Color32::from_rgb(15, 20, 27),
            surface: Color32::from_rgb(21, 28, 38),
            elevated: Color32::from_rgb(28, 37, 51),
            sunken: Color32::from_rgb(11, 15, 20),
            border: Color32::from_rgb(35, 46, 62),
            border_strong: Color32::from_rgb(50, 65, 86),
            text: Color32::from_rgb(232, 238, 246),
            text_secondary: Color32::from_rgb(152, 169, 190),
            text_muted: Color32::from_rgb(100, 118, 141),
            accent,
            accent_contrast,
            meter_low: Color32::from_rgb(44, 181, 141),
            meter_mid: Color32::from_rgb(230, 172, 67),
            meter_high: Color32::from_rgb(224, 90, 101),
            rec: Color32::from_rgb(228, 80, 92),
            solo: Color32::from_rgb(230, 172, 67),
            mute: Color32::from_rgb(84, 150, 236),
        },
    }
}

pub fn apply_theme(ctx: &egui::Context, theme: ThemeId, accent: AccentId) -> Palette {
    let p = build_palette(theme, accent);
    let mut visuals = if theme == ThemeId::StudioLight {
        Visuals::light()
    } else {
        Visuals::dark()
    };

    visuals.panel_fill = p.canvas;
    visuals.window_fill = p.surface;
    visuals.window_stroke = Stroke::new(1.0, p.border_strong);
    visuals.window_rounding = Rounding::same(6.0);
    visuals.override_text_color = Some(p.text);

    visuals.widgets.noninteractive.bg_fill = p.surface;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, p.border);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0, p.text_secondary);
    visuals.widgets.noninteractive.rounding = Rounding::same(4.0);

    visuals.widgets.inactive.bg_fill = p.elevated;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, p.border);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, p.text);
    visuals.widgets.inactive.rounding = Rounding::same(4.0);

    visuals.widgets.hovered.bg_fill = p.border;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, p.border_strong);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0, p.text);

    visuals.widgets.active.bg_fill = p.accent;
    visuals.widgets.active.bg_stroke = Stroke::new(1.0, p.accent);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0, p.accent_contrast);

    visuals.selection.bg_fill = p.accent;
    visuals.selection.stroke = Stroke::new(1.0, p.accent_contrast);

    ctx.set_visuals(visuals);
    ctx.style_mut(|style| {
        style.spacing.scroll.floating = true;
        style.spacing.scroll.bar_width = 5.0;
        style.spacing.scroll.floating_allocated_width = 0.0;
        style.spacing.scroll.dormant_background_opacity = 0.0;
        style.spacing.scroll.dormant_handle_opacity = 0.0;
        style.spacing.scroll.interact_background_opacity = 0.0;
        style.spacing.scroll.active_background_opacity = 0.0;
        style.spacing.scroll.handle_min_length = 24.0;
    });
    p
}
