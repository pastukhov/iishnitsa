import base64
import concurrent.futures
import json
import tempfile
import threading
import struct
import zlib
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from mock import Server, PNG
from verify import verify


class MockContract(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.log = Path(self.temp.name) / 'requests.jsonl'
        self.server = Server(('127.0.0.1', 0), self.log)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def chat(self, prompt, messages=None):
        payload = {'model': 'gpt-4o-mini', 'stream': True, 'messages': messages or [{'role': 'user', 'content': prompt}]}
        return self.post('/v1/chat/completions', payload)

    def post(self, path, payload):
        request = urllib.request.Request(self.url + path, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
        return urllib.request.urlopen(request, timeout=5)

    def events(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def test_models(self):
        with urllib.request.urlopen(self.url + '/v1/models', timeout=5) as response:
            self.assertEqual([x['id'] for x in json.load(response)['data']], ['gpt-4o-mini', 'gpt-image-1'])

    def test_sse_and_count(self):
        with self.chat('E2E online proof') as response:
            self.assertIn(b'data: [DONE]', response.read())
        verify('02-offline-delete', self.events())
        with self.chat('E2E withdrawn') as response:
            response.read()
        with self.assertRaises(AssertionError):
            verify('02-offline-delete', self.events())

    def test_replay_context(self):
        with self.chat('E2E offline first') as response:
            response.read()
        messages = [{'role': 'user', 'content': 'E2E offline first'}, {'role': 'assistant', 'content': 'Reply: E2E offline first'}, {'role': 'user', 'content': 'E2E offline second'}]
        with self.chat('E2E offline second', messages) as response:
            response.read()
        verify('03-offline-context', self.events())
        events = self.events()
        requests = [e for e in events if e['kind'] == 'request']
        requests[1]['messages'] = messages[2:]
        with self.assertRaises(AssertionError):
            verify('03-offline-context', events)

    def test_gate_and_image(self):
        with concurrent.futures.ThreadPoolExecutor() as pool:
            future = pool.submit(self.post, '/v1/images/generations', {'model': 'gpt-image-1', 'prompt': 'E2E image A'})
            with self.post('/control/release/image', {}) as response:
                self.assertEqual(json.load(response), {'ok': True})
            with future.result(timeout=5) as response:
                raw = json.load(response)['data'][0]
            self.assertEqual(raw['b64_json'], PNG)
            png = base64.b64decode(raw['b64_json'])
            self.assertTrue(png.startswith(b'\x89PNG\r\n\x1a\n'))
            offset = 8
            while offset < len(png):
                size = struct.unpack_from('>I', png, offset)[0]
                payload = png[offset + 4:offset + 8 + size]
                checksum = struct.unpack_from('>I', png, offset + 8 + size)[0]
                self.assertEqual(zlib.crc32(payload), checksum)
                offset += 12 + size
            self.assertEqual(offset, len(png))
        verify('07-delayed-image', self.events())

    def test_empty(self):
        with self.chat('E2E empty') as response:
            payload = response.read()
        self.assertIn(b'[DONE]', payload)
        self.assertNotIn(b'"content"', payload)

    def test_401(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.chat('E2E unauthorized')
        self.assertEqual(error.exception.code, 401)
        error.exception.close()

    def test_partial_disconnect(self):
        with self.chat('E2E disconnect') as response:
            self.assertIn(b'E2E partial reply', response.readline())
            with self.post('/control/release/disconnect', {}) as control:
                control.read()
            import http.client
            with self.assertRaises(http.client.IncompleteRead):
                response.read()


if __name__ == '__main__':
    unittest.main()
