use std::sync::Mutex;

use sonora::{
    AudioProcessing, Config, StreamConfig,
    config::{AdaptiveDigital, EchoCanceller, GainController2, NoiseSuppression},
};

const SAMPLE_RATE: u32 = 48_000;
const FRAME_SIZE: usize = SAMPLE_RATE as usize / 100;

struct Processor {
    apm: AudioProcessing,
    echo: bool,
    buffers: [[f32; FRAME_SIZE]; 4],
}

// Each AudioWorklet node gets a separate WebAssembly instance and linear memory.
static PROCESSOR: Mutex<Option<Processor>> = Mutex::new(None);

#[unsafe(no_mangle)]
pub extern "C" fn sonora_init(denoise: u32, gain: u32, echo: u32, delay_ms: i32) -> *mut f32 {
    let echo = echo != 0;
    let stream = StreamConfig::new(SAMPLE_RATE, 1);
    let config = Config {
        echo_canceller: echo.then(EchoCanceller::default),
        noise_suppression: (denoise != 0).then(NoiseSuppression::default),
        gain_controller2: (gain != 0).then(|| GainController2 {
            adaptive_digital: Some(AdaptiveDigital::default()),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut apm = AudioProcessing::builder()
        .config(config)
        .capture_config(stream)
        .render_config(stream)
        .build();
    if echo {
        let _ = apm.set_stream_delay_ms(delay_ms);
    }
    let mut slot = PROCESSOR.lock().unwrap();
    let processor = slot.insert(Processor {
        apm,
        echo,
        buffers: [[0.0; FRAME_SIZE]; 4],
    });
    processor.buffers.as_mut_ptr().cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn sonora_process() {
    let mut slot = PROCESSOR.lock().unwrap();
    let Processor {
        apm,
        echo,
        buffers: [input, output, render, render_output],
    } = slot.as_mut().unwrap();
    if *echo {
        let _ = apm.process_render_f32(&[render], &mut [render_output]);
    }
    if apm.process_capture_f32(&[input], &mut [output]).is_err() {
        output.copy_from_slice(input);
    }
}
