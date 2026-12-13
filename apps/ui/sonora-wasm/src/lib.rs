use std::sync::Mutex;

use sonora::{
    AudioProcessing, Config, StreamConfig,
    config::{AdaptiveDigital, GainController2, NoiseSuppression},
};

const SAMPLE_RATE: u32 = 48_000;
const FRAME_SIZE: usize = SAMPLE_RATE as usize / 100;

struct Processor {
    apm: AudioProcessing,
    buffers: [[f32; FRAME_SIZE]; 2],
}

// Each AudioWorklet node gets a separate WebAssembly instance and linear memory.
static PROCESSOR: Mutex<Option<Processor>> = Mutex::new(None);

#[unsafe(no_mangle)]
pub extern "C" fn sonora_init(denoise: u32, gain: u32) -> *mut f32 {
    let stream = StreamConfig::new(SAMPLE_RATE, 1);
    let config = Config {
        noise_suppression: (denoise != 0).then(NoiseSuppression::default),
        gain_controller2: (gain != 0).then(|| GainController2 {
            adaptive_digital: Some(AdaptiveDigital::default()),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut slot = PROCESSOR.lock().unwrap();
    let processor = slot.insert(Processor {
        apm: AudioProcessing::builder()
            .config(config)
            .capture_config(stream)
            .build(),
        buffers: [[0.0; FRAME_SIZE]; 2],
    });
    processor.buffers.as_mut_ptr().cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn sonora_process() {
    let mut slot = PROCESSOR.lock().unwrap();
    let Processor {
        apm,
        buffers: [input, output],
    } = slot.as_mut().unwrap();
    if apm.process_capture_f32(&[input], &mut [output]).is_err() {
        output.copy_from_slice(input);
    }
}
