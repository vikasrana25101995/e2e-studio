// utilityProcess entry: one request in (a test run or a page crawl), events out. Main kills this process when done.
import { crawlForWorker, runForWorker, type CrawlRequest, type WorkerRequest } from '@e2e-studio/runner';

process.parentPort.once('message', (e) => {
  const req = e.data as WorkerRequest | CrawlRequest;
  const post = (ev: unknown) => process.parentPort.postMessage(ev);
  if ('kind' in req && req.kind === 'crawl') void crawlForWorker(req, post);
  else void runForWorker(req as WorkerRequest, post);
});
