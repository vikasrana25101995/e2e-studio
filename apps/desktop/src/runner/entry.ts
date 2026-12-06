// utilityProcess entry: one test run in, events out. Main kills this process when done.
import { runForWorker, type WorkerRequest } from '@e2e-studio/runner';

process.parentPort.once('message', (e) => {
  void runForWorker(e.data as WorkerRequest, (ev) => process.parentPort.postMessage(ev));
});
