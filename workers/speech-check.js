// Local Silero VAD. No microphone access or media upload.
importScripts("./ort.wasm.min.js");
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("./", self.location.href).href;

self.onmessage = async ({ data: pcm }) => {
  try {
    const session = await ort.InferenceSession.create(new URL("./silero_vad_v6.onnx", self.location.href).href,
      { executionProviders: ["wasm"] });
    const sr = new ort.Tensor("int64", [16000n]);
    let state = new ort.Tensor("float32", new Float32Array(256), [2,1,128]);
    const voiced = [];
    let run = 0;
    for (let i = 0; i < pcm.length; i += 512) {
      const samples = new Float32Array(576);
      samples.set(pcm.subarray(Math.max(0, i - 64), i + 512), i ? 0 : 64);
      const input = new ort.Tensor("float32", samples, [1,576]);
      const next = await session.run({ input, state, sr });
      state.dispose();
      input.dispose();
      state = next.stateN;
      const score = next.output.data[0];
      next.output.dispose();
      run = score >= .5 ? run + 1 : 0;
      if (run < 3) continue;
      const last = voiced.at(-1);
      const startSec = Math.max(0, (i - 1024) / 16000);
      const endSec = (i + 512) / 16000;
      if (last && startSec - last.endSec < .32) last.endSec = endSec;
      else voiced.push({startSec, endSec});
    }
    await session.release();
    postMessage({voiced});
  } catch (error) {
    postMessage({error: String(error)});
  }
};
