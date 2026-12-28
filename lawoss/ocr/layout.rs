// Standalone wasm module, all six exported symbols are owned here.
// One thread per layout worker. JS supplies the original 64-bit
// coefficients and stages four source scanlines for each output scanline.
use std::cell::RefCell;
const SIDE: usize = 800;
const TILE: usize = 8;
const WIDTH: usize = 20_000;

struct Buffers {
    input: Vec<u8>,
    positions: Vec<u32>,
    wx: Vec<f64>,
    wy: Vec<f64>,
    output: Vec<f32>,
}
thread_local! {
    static DATA: RefCell<Buffers> = RefCell::new(Buffers {
        input: vec![0; WIDTH * 4 * 4 * TILE],
        positions: vec![0; SIDE * 4],
        wx: vec![0.; SIDE * 4],
        wy: vec![0.; TILE * 4],
        output: vec![0.; TILE * SIDE * 3],
    });
}
macro_rules! address {
    ($field:ident) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $field() -> usize {
            DATA.with_borrow_mut(|b| b.$field.as_mut_ptr() as usize)
        }
    };
}
address!(input);
address!(positions);
address!(wx);
address!(wy);
address!(output);

#[inline(always)]
fn scale(v: f64) -> f32 {
    // All negative channels clamp to +0, so positive half-ties are sufficient.
    if v <= 0. {
        0.
    } else if v >= 255. {
        1.
    } else {
        (v.round() / 255.) as f32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn resize(width: usize) -> u32 {
    if width == 0 || width > WIDTH {
        return 0;
    }
    DATA.with_borrow_mut(|b| {
        if b.positions.iter().any(|&p| p as usize >= width) {
            return 0;
        }
        for y in 0..TILE {
            for x in 0..SIDE {
                let (mut r, mut g, mut blue) = (0., 0., 0.);
                for i in 0..4 {
                    let row = y * 4 + i;
                    for j in 0..4 {
                        let col = x * 4 + j;
                        let offset = (row * width + b.positions[col] as usize) * 4;
                        let w = b.wy[row] * b.wx[col];
                        r += b.input[offset] as f64 * w;
                        g += b.input[offset + 1] as f64 * w;
                        blue += b.input[offset + 2] as f64 * w;
                    }
                }
                let index = y * SIDE + x;
                b.output[index] = scale(r);
                b.output[index + TILE * SIDE] = scale(g);
                b.output[index + 2 * TILE * SIDE] = scale(blue);
            }
        }
        1
    })
}
