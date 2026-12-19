#!/usr/bin/env python3
import collections
import json
import sys
from pathlib import Path

EXPECTED = {
    '01-draft-undo': ['E2E anchor A', 'E2E anchor B'],
    '02-offline-delete': ['E2E online proof'],
    '03-offline-context': ['E2E offline first', 'E2E offline second'],
    '04-stop': ['E2E stop', 'E2E after stop'],
    '05-partial-disconnect': ['E2E disconnect'],
    '06-native-scroll': ['E2E scroll'],
    '07-delayed-image': ['E2E image A'],
    '08-provider-roundtrip': ['E2E provider proof'],
    '09-invalid-mcp-import': [],
    '10-replay-switch': ['E2E replay A', 'E2E parallel B'],
    '11-empty-reply': ['E2E empty', 'E2E next'],
    '12-history-pairing': ['E2E first', 'E2E second'],
    '13-replay-401': ['E2E unauthorized', 'E2E after unauthorized'],
    '14-attachment-draft': ['E2E anchor A', 'E2E anchor B'],
    '15-model-persistence': ['E2E model proof'],
}


def verify(name, events):
    requests = [e for e in events if e['kind'] == 'request']
    actual = [r['prompt'] for r in requests]
    assert collections.Counter(actual) == collections.Counter(EXPECTED[name]), (name, actual)
    assert not [e for e in events if e['kind'] in ('gate_timeout', 'unexpected')], events
    for request in requests:
        assert request['model'] == ('gpt-image-1' if request['path'].endswith('/generations') else 'gpt-4o-mini'), request
        assert not any('Queued. Will retry' in str(m.get('content')) for m in request['messages']), request
    if name == '03-offline-context':
        assert actual == EXPECTED[name], actual
        messages = requests[1]['messages']
        assert any(m['role'] == 'assistant' and 'Reply: E2E offline first' in str(m['content']) for m in messages), messages
    if name == '07-delayed-image':
        assert requests[0]['path'] == '/v1/images/generations', requests
    print(f'{name}: server contract passed ({len(requests)} requests)')


if __name__ == '__main__':
    verify(sys.argv[1], [json.loads(line) for line in Path(sys.argv[2]).read_text().splitlines()])
