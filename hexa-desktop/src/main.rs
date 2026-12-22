mod audio;
mod dsp;
mod model;
mod theme;
mod ui;

use ui::HexaApp;

const APP_TITLE: &str = concat!("Hexa Alpha — v", env!("CARGO_PKG_VERSION"));

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1360.0, 820.0])
            .with_min_inner_size([960.0, 620.0])
            .with_title(APP_TITLE),
        ..Default::default()
    };

    eframe::run_native(
        "Hexa",
        options,
        Box::new(|cc| Ok(Box::new(HexaApp::new(cc)))),
    )
}
