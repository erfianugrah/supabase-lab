// Client half of TL07: what dart:io's HttpClient does with a bad certificate.
//
//   dart run dart-verify-probe.dart <spec.json>
//
// spec.json is a list of probes: {key, url, trust: "ca" | "system", ca?: path,
// mode: "strict" | "cb_false" | "cb_true"}. `ca` builds a SecurityContext that
// trusts only that file; `system` is the platform default. `strict` sets no
// badCertificateCallback; the other two set one that records what it was
// handed and returns false / true. One JSON object on the last stdout line:
// the Dart version and one result per probe. No network beyond the URLs given.
import 'dart:convert';
import 'dart:io';

Future<Map<String, Object?>> probe(Map<String, dynamic> p) async {
  SecurityContext? ctx;
  if (p['trust'] == 'ca') {
    ctx = SecurityContext(withTrustedRoots: false)
      ..setTrustedCertificates(p['ca'] as String);
  }
  final mode = p['mode'] as String;
  final client = HttpClient(context: ctx)
    ..connectionTimeout = const Duration(seconds: 10);
  Map<String, Object?>? callback;
  if (mode != 'strict') {
    client.badCertificateCallback = (X509Certificate cert, String host, int port) {
      callback = {
        'subject': cert.subject,
        'issuer': cert.issuer,
        'notBefore': cert.startValidity.toUtc().toIso8601String(),
        'notAfter': cert.endValidity.toUtc().toIso8601String(),
        'host': host,
        'port': port,
      };
      return mode == 'cb_true';
    };
  }
  final out = <String, Object?>{'key': p['key']};
  try {
    final res = await (await client.getUrl(Uri.parse(p['url'] as String))).close();
    await res.drain<void>();
    out['connected'] = true;
    out['status'] = res.statusCode;
  } catch (e) {
    out['connected'] = false;
    out['errorType'] = e.runtimeType.toString();
    out['error'] = e.toString();
  }
  out['callback'] = callback;
  client.close(force: true);
  return out;
}

Future<void> main(List<String> args) async {
  final probes = (jsonDecode(File(args.first).readAsStringSync()) as List).cast<Map<String, dynamic>>();
  final results = <Map<String, Object?>>[];
  for (final p in probes) {
    results.add(await probe(p));
  }
  print(jsonEncode({
    'dart': Platform.version,
    'os': Platform.operatingSystem,
    'results': results,
  }));
}
