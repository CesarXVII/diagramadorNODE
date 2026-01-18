// src/utils/generate.flutter.js
function generateFlutterProject(
  model,
  {
    appId = 'com.example.app',          // se usa para ubicar MainActivity.kt (embedding v2)
    appName = 'flutter_app',
    baseUrl = 'http://localhost:8080',  // backend por defecto (se reescribe a 10.0.2.2 en Android)
  } = {}
) {
  const m = normalizeInput(model);
  if (!m.classes?.length) throw new Error('El modelo no contiene clases válidas.');

  // helpers
  const plural = (s) => (s && s.endsWith('s') ? s : `${s}s`);
  const lcFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const paramCase = (s) =>
    String(s || '')
      .trim()
      .replace(/[_\s]+/g, '-')
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/-+/g, '-')
      .toLowerCase();

  const files = {};
  const root = `${appName}/`;
  const kotlinPkgPath = appId.replace(/\./g, '/');

  // ---------- raíz ----------
  files[`${root}pubspec.yaml`] = pubspecYaml(appName);
  files[`${root}analysis_options.yaml`] = analysisOptions();

  // ---------- Android (embedding v2 + permisos + cleartext en todas las builds) ----------
  files[`${root}android/app/src/main/AndroidManifest.xml`] = androidMainManifest(appName);
  files[`${root}android/app/src/main/res/xml/network_security_config.xml`] = androidNetworkSecurityConfig();
  files[`${root}android/app/src/debug/AndroidManifest.xml`] = androidDebugManifest();
  files[`${root}android/app/src/main/kotlin/${kotlinPkgPath}/MainActivity.kt`] = androidMainActivityKotlin(appId);

  // ---------- lib base ----------
  files[`${root}lib/main.dart`] = mainDart(appName, m);
  files[`${root}lib/api/api_client.dart`] = apiClientDart(baseUrl);
  files[`${root}lib/screens/ping_screen.dart`] = pingScreenDart();

  // por entidad
  for (const c of m.classes) {
    const className = c.name; // CamelCase
    const fileBase = lcFirst(className);

    files[`${root}lib/models/${fileBase}.dart`] = modelDart(className, c);
    files[`${root}lib/services/${fileBase}_service.dart`] = serviceDart(className, c);
    files[`${root}lib/screens/${fileBase}/${fileBase}_list_screen.dart`] = listScreenDart(className, c);
    files[`${root}lib/screens/${fileBase}/${fileBase}_form_screen.dart`] = formScreenDart(className, c);
  }

  return files;

  // ================= templates =================
  function pubspecYaml(name) {
    return `name: ${name}
description: Generated Flutter client from UML
publish_to: "none"

environment:
  sdk: ">=3.4.0 <4.0.0"

dependencies:
  flutter:
    sdk: flutter
  dio: ^5.5.0

dev_dependencies:
  flutter_test:
    sdk: flutter
  flutter_lints: ^3.0.0

flutter:
  uses-material-design: true
`;
  }

  function analysisOptions() {
    return `include: package:flutter_lints/flutter.yaml

linter:
  rules:
    prefer_single_quotes: true
    always_declare_return_types: true
`;
  }

  // Manifest principal: INTERNET + cleartext todas las builds + embedding v2 + networkSecurityConfig
  function androidMainManifest(appName) {
    return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

  <uses-permission android:name="android.permission.INTERNET" />

  <application
      android:label="${appName}"
      android:icon="@mipmap/ic_launcher"
      android:name="\${applicationName}"
      android:usesCleartextTraffic="true"
      android:networkSecurityConfig="@xml/network_security_config">

      <activity
          android:name="io.flutter.embedding.android.FlutterActivity"
          android:exported="true"
          android:theme="@style/LaunchTheme"
          android:configChanges="orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|locale|layoutDirection|fontScale|screenLayout|density|uiMode"
          android:hardwareAccelerated="true"
          android:windowSoftInputMode="adjustResize">
          <intent-filter>
              <action android:name="android.intent.action.MAIN"/>
              <category android:name="android.intent.category.LAUNCHER"/>
          </intent-filter>
      </activity>

      <meta-data
          android:name="io.flutter.embedding.android.NormalTheme"
          android:resource="@style/NormalTheme" />

      <!-- Fuerza Flutter Embedding v2 -->
      <meta-data
          android:name="flutterEmbedding"
          android:value="2" />
  </application>
</manifest>`;
  }

  // Archivo de política de red: cleartext permitido (Android 9+)
  function androidNetworkSecurityConfig() {
    return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>`;
  }

  // Manifest de debug: sin package + cleartext HTTP
  function androidDebugManifest() {
    return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:usesCleartextTraffic="true" />
</manifest>`;
  }

  // MainActivity en Kotlin (embedding v2)
  function androidMainActivityKotlin(pkg) {
    return `package ${pkg}

import io.flutter.embedding.android.FlutterActivity

class MainActivity: FlutterActivity()
`;
  }

  // ApiClient: soporta --dart-define=BASE_URL, 10.0.2.2 en Android, timeouts y logging
  function apiClientDart(defaultBase) {
    return `import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'dart:io' show Platform;

const String _envBase = String.fromEnvironment(
  'BASE_URL',
  defaultValue: '${defaultBase}',
);

String _resolveBase(String raw) {
  try {
    final u = Uri.parse(raw);

    // Web: tal cual
    if (kIsWeb) return u.toString();

    // Android emulador: localhost/127.0.0.1 -> 10.0.2.2
    if (!kIsWeb && Platform.isAndroid) {
      final isLocal = (u.host == 'localhost' || u.host == '127.0.0.1');
      final host = isLocal ? '10.0.2.2' : u.host;
      return u.replace(host: host).toString();
    }

    // iOS sim/desktop: 127.0.0.1 mejor que "localhost"
    final host = (u.host == 'localhost') ? '127.0.0.1' : u.host;
    return u.replace(host: host).toString();
  } catch (_) {
    return raw;
  }
}

class ApiClient {
  static final ApiClient _i = ApiClient._internal();
  factory ApiClient() => _i;
  ApiClient._internal() {
    dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) {
        // ignore: avoid_print
        print('[DIO][REQ] \${options.method} \${options.baseUrl}\${options.path}');
        return handler.next(options);
      },
      onError: (e, handler) {
        // ignore: avoid_print
        print('[DIO][ERR] \${e.type} \${e.message}');
        return handler.next(e);
      },
      onResponse: (res, handler) {
        // ignore: avoid_print
        print('[DIO][RES] \${res.statusCode} \${res.requestOptions.path}');
        return handler.next(res);
      },
    ));
  }

  final Dio dio = Dio(BaseOptions(
    baseUrl: _resolveBase(_envBase) + '/api',
    headers: {'Content-Type': 'application/json'},
    connectTimeout: const Duration(seconds: 30),
    receiveTimeout: const Duration(seconds: 30),
    sendTimeout: const Duration(seconds: 30),
  ));
}
`;
  }

  function mainDart(appName, model) {
    const routes = (model.classes || [])
      .map((cls) => {
        const path = `/${paramCase(plural(cls.name))}`;
        return `'/${paramCase(plural(cls.name))}': (ctx) => ${cls.name}ListScreen(basePath: '${path}'),`;
      })
      .join('\n        ');

    const tiles = (model.classes || [])
      .map((cls) => {
        const route = `/${paramCase(plural(cls.name))}`;
        return `ListTile(
            title: Text('${plural(cls.name)}'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.pushNamed(context, '${route}'),
          ),`;
      })
      .join('\n          ');

    return `import 'package:flutter/material.dart';
${(model.classes || [])
  .map((c) => `import 'screens/${lcFirst(c.name)}/${lcFirst(c.name)}_list_screen.dart';`)
  .join('\n')}
import 'screens/ping_screen.dart';

void main() {
  runApp(const MyApp());
}

class MyApp extends StatelessWidget {
  const MyApp({super.key});
  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '${appName}',
      theme: ThemeData(useMaterial3: true, colorSchemeSeed: Colors.blue),
      routes: {
        '/': (ctx) => const HomeScreen(),
        '/ping': (ctx) => const PingScreen(),
        ${routes}
      },
      initialRoute: '/',
    );
  }
}

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('UML → Flutter')),
      body: ListView(
        children: [
          ListTile(
            title: const Text('Ping API'),
            subtitle: const Text('Probar GET /api/ping y ver baseUrl'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.pushNamed(context, '/ping'),
          ),
          ${tiles}
        ],
      ),
    );
  }
}
`;
  }

  function dartBaseType(t) {
    const s = String(t || 'string').toLowerCase();
    switch (s) {
      case 'int':
      case 'integer':
      case 'long':
      case 'bigint':
      case 'number':
        return 'int';
      case 'float':
      case 'double':
      case 'decimal':
        return 'double';
      case 'bool':
      case 'boolean':
        return 'bool';
      default:
        return 'String';
    }
  }

  function idFieldNameOf(cls) {
    return (cls.attributes || []).find((a) => a.id)?.name || 'id';
  }

  function modelDart(className, cls) {
    const fields = (cls.attributes || [])
      .map((a) => {
        const base = dartBaseType(a.type);
        const isNullable = a.id ? true : a.nullable !== false;
        return `  final ${base}${isNullable ? '?' : ''} ${a.name};`;
      })
      .join('\n');

    const ctorParams = (cls.attributes || [])
      .map((a) => `    this.${a.name},`)
      .join('\n');

    const fromJson = (cls.attributes || [])
      .map((a) => {
        const base = dartBaseType(a.type);
        const key = a.name;
        if (base === 'int') {
          return `      ${key}: (json['${key}'] is num) ? (json['${key}'] as num).toInt() : int.tryParse('\${json['${key}']}'),`;
        }
        if (base === 'double') {
          return `      ${key}: (json['${key}'] is num) ? (json['${key}'] as num).toDouble() : double.tryParse('\${json['${key}']}'),`;
        }
        if (base === 'bool') {
          return `      ${key}: (json['${key}'] is bool) ? json['${key}'] as bool : (json['${key}']?.toString().toLowerCase() == 'true'),`;
        }
        return `      ${key}: json['${key}']?.toString(),`;
      })
      .join('\n');

    const toJson = (cls.attributes || [])
      .map((a) => `      '${a.name}': ${a.name},`)
      .join('\n');

    return `class ${className} {
${fields}

  const ${className}({
${ctorParams}
  });

  factory ${className}.fromJson(Map<String, dynamic> json) {
    return ${className}(
${fromJson}
    );
  }

  Map<String, dynamic> toJson() => {
${toJson}
  };
}
`;
  }

  function sampleValue(attr) {
    const t = String(attr.type || 'string').toLowerCase();
    if (attr.id) return null;
    switch (t) {
      case 'int':
      case 'integer':
      case 'long':
      case 'bigint':
      case 'number':
        return 1;
      case 'float':
      case 'double':
      case 'decimal':
        return 123.45;
      case 'bool':
      case 'boolean':
        return true;
      default:
        return attr.name.toLowerCase() === 'email' ? 'demo@example.com' : 'demo';
    }
  }

  function serviceDart(className, cls) {
    const fileBase = lcFirst(className);
    const base = `/${paramCase(plural(className))}`; // SIN /api aquí (ApiClient ya añade /api)
    const idField = idFieldNameOf(cls);

    return `import 'package:dio/dio.dart';
import '../api/api_client.dart';
import '../models/${fileBase}.dart';

class ${className}Service {
  final _dio = ApiClient().dio;
  final String basePath;

  ${className}Service({this.basePath = '${base}'});

  Future<List<${className}>> findAll() async {
    final res = await _dio.get(basePath);
    final data = res.data as List<dynamic>;
    return data.map((e) => ${className}.fromJson(e as Map<String, dynamic>)).toList();
  }

  Future<${className}> findById(dynamic id) async {
    final res = await _dio.get('\$basePath/\$id');
    return ${className}.fromJson(res.data as Map<String, dynamic>);
  }

  Future<${className}> create(${className} item) async {
    final res = await _dio.post(basePath, data: item.toJson());
    return ${className}.fromJson(res.data as Map<String, dynamic>);
  }

  Future<${className}> update(dynamic id, ${className} item) async {
    final res = await _dio.put('\$basePath/\$id', data: item.toJson());
    return ${className}.fromJson(res.data as Map<String, dynamic>);
  }

  Future<void> delete(dynamic id) async {
    await _dio.delete('\$basePath/\$id');
  }

  ${className} blank() {
    return ${className}(
${(cls.attributes || [])
  .map((a) => {
    if (a.id) return `      // ${a.name}: null,`;
    const t = String(a.type || 'string').toLowerCase();
    if (t === 'int' || t === 'integer' || t === 'long' || t === 'bigint' || t === 'number') {
      return `      ${a.name}: 0,`;
    }
    if (t === 'float' || t === 'double' || t === 'decimal') {
      return `      ${a.name}: 0.0,`;
    }
    if (t === 'bool' || t === 'boolean') {
      return `      ${a.name}: false,`;
    }
    return `      ${a.name}: '',`;
  })
  .join('\n')}
    );
  }

  String idOf(${className} it) => (it.${idField}?.toString() ?? '');
}
`;
  }

  function listScreenDart(className, cls) {
    const fileBase = lcFirst(className);
    const title = `${plural(className)}`;
    const idField = idFieldNameOf(cls);
    const firstField =
      (cls.attributes || []).find((a) => !a.id)?.name ||
      (cls.attributes || [])[0]?.name ||
      'toString';

    return `import 'package:flutter/material.dart';
import '../../services/${fileBase}_service.dart';
import '../../models/${fileBase}.dart';
import '${fileBase}_form_screen.dart';

class ${className}ListScreen extends StatefulWidget {
  final String basePath;
  const ${className}ListScreen({super.key, required this.basePath});

  @override
  State<${className}ListScreen> createState() => _${className}ListScreenState();
}

class _${className}ListScreenState extends State<${className}ListScreen> {
  late final ${className}Service service = ${className}Service(basePath: widget.basePath);
  List<${className}> items = [];
  bool loading = false;
  String? error;

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { loading = true; error = null; });
    try {
      items = await service.findAll();
    } catch (e) { error = e.toString(); }
    setState(() { loading = false; });
  }

  Future<void> _create() async {
    final created = await Navigator.push<${className}?>(context,
      MaterialPageRoute(builder: (_) => ${className}FormScreen(service: service))
    );
    if (created != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Creado id: \${service.idOf(created)}'))
      );
      _load();
    }
  }

  Future<void> _edit(${className} it) async {
    final updated = await Navigator.push<${className}?>(context,
      MaterialPageRoute(builder: (_) => ${className}FormScreen(service: service, initial: it))
    );
    if (updated != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Actualizado id: \${service.idOf(updated)}'))
      );
      _load();
    }
  }

  Future<void> _delete(${className} it) async {
    final id = it.${idField};
    if (id == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Confirmar eliminación'),
        content: Text('¿Eliminar el registro con id: \$id?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Eliminar')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await service.delete(id);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Eliminado')));
      _load();
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Error al eliminar: \$e')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text('${title}')),
      body: loading ? const Center(child: CircularProgressIndicator()) :
        error != null ? Center(child: Text(error!)) :
        RefreshIndicator(
          onRefresh: _load,
          child: ListView.builder(
            itemCount: items.length,
            itemBuilder: (ctx, i) {
              final it = items[i];
              final subtitle = it.toJson().entries.map((e) => '\${e.key}: \${e.value}').take(3).join(' • ');
              return ListTile(
                title: Text(it.${firstField}?.toString() ?? '${className}'),
                subtitle: Text(subtitle),
                onTap: () => _edit(it),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(icon: const Icon(Icons.edit), onPressed: () => _edit(it)),
                    IconButton(icon: const Icon(Icons.delete), onPressed: () => _delete(it)),
                  ],
                ),
              );
            },
          ),
        ),
      floatingActionButton: FloatingActionButton(
        onPressed: _create,
        child: const Icon(Icons.add),
      ),
    );
  }
}
`;
  }

// Reemplaza por completo esta función en src/utils/generate.flutter.js
function formScreenDart(className, cls) {
  const fileBase = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
  const lcName = fileBase(className);
  const idField = (cls.attributes || []).find(a => a.id)?.name || 'id';

  const controllers = (cls.attributes || [])
    .filter(a => !a.id && !['bool','boolean'].includes(String(a.type || 'string').toLowerCase()))
    .map(a => `  final _${a.name}Ctrl = TextEditingController();`).join('\n');

  const boolVars = (cls.attributes || [])
    .filter(a => !a.id && ['bool','boolean'].includes(String(a.type || 'string').toLowerCase()))
    .map(a => `  bool _${a.name}Val = false;`).join('\n');

  const initAssigns = (cls.attributes || [])
    .map(a => {
      const t = String(a.type || 'string').toLowerCase();
      if (a.id) return `    // ${a.name}: id solo lectura`;
      if (t === 'bool' || t === 'boolean') return `    _${a.name}Val = (widget.initial?.${a.name} ?? false);`;
      return `    _${a.name}Ctrl.text = widget.initial?.${a.name}?.toString() ?? '';`;
    }).join('\n');

  // Cada widget de campo SIN la coma final (la añadimos al final de la lista)
  const fieldWidgets = (cls.attributes || [])
    .filter(a => !a.id)
    .map(a => {
      const t = String(a.type || 'string').toLowerCase();
      const label = a.name[0].toUpperCase() + a.name.slice(1);
      const required = a.nullable === false;

      if (t === 'bool' || t === 'boolean') {
        return `
          SwitchListTile(
            title: const Text('${label}'),
            value: _${a.name}Val,
            onChanged: (v) => setState(() => _${a.name}Val = v)
          )`.trim();
      }

      const keyboard =
        (t === 'int' || t === 'integer' || t === 'long' || t === 'bigint' || t === 'number')
          ? 'TextInputType.number'
          : (t === 'float' || t === 'double' || t === 'decimal')
              ? 'const TextInputType.numberWithOptions(decimal: true)'
              : 'TextInputType.text';

      const validator = required ? `validator: (v) => (v == null || v.trim().isEmpty) ? 'Requerido' : null,` : ``;

      return `
          TextFormField(
            controller: _${a.name}Ctrl,
            keyboardType: ${keyboard},
            decoration: const InputDecoration(labelText: '${label}'),
            ${validator}
          )`.trim();
    }).join(',\n'); // <- separa cada widget con coma

  // Si hay campos, añade una coma final para separar del SizedBox siguiente
  const fieldsBlock = fieldWidgets.length ? `${fieldWidgets},` : '';

  const setFromCtrls = (cls.attributes || [])
    .map(a => {
      if (a.id) return `      // ${a.name}: (no se modifica aquí)`;
      const t = String(a.type || 'string').toLowerCase();
      if (t === 'bool' || t === 'boolean') return `      ${a.name}: _${a.name}Val,`;
      if (t === 'int' || t === 'integer' || t === 'long' || t === 'bigint' || t === 'number') return `      ${a.name}: int.tryParse(_${a.name}Ctrl.text),`;
      if (t === 'float' || t === 'double' || t === 'decimal') return `      ${a.name}: double.tryParse(_${a.name}Ctrl.text),`;
      return `      ${a.name}: _${a.name}Ctrl.text.trim(),`;
    }).join('\n');

  const disposeCtrls = (cls.attributes || [])
    .filter(a => !a.id && !['bool','boolean'].includes(String(a.type || 'string').toLowerCase()))
    .map(a => `    _${a.name}Ctrl.dispose();`).join('\n');

  return `import 'package:flutter/material.dart';
import '../../models/${lcName}.dart';
import '../../services/${lcName}_service.dart';

class ${className}FormScreen extends StatefulWidget {
  final ${className}Service service;
  final ${className}? initial;
  const ${className}FormScreen({super.key, required this.service, this.initial});

  @override
  State<${className}FormScreen> createState() => _${className}FormScreenState();
}

class _${className}FormScreenState extends State<${className}FormScreen> {
  final _formKey = GlobalKey<FormState>();
${controllers}
${boolVars}

  @override
  void initState() {
    super.initState();
${initAssigns}
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;

    final current = ${className}(
${setFromCtrls}
      ${idField}: widget.initial?.${idField},
    );

    try {
      ${className} res;
      if (widget.initial?.${idField} != null) {
        res = await widget.service.update(widget.initial!.${idField}, current);
      } else {
        res = await widget.service.create(current);
      }
      if (!mounted) return;
      Navigator.pop(context, res);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Error: \$e')));
    }
  }

  @override
  void dispose() {
${disposeCtrls}
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isEditing = widget.initial?.${idField} != null;
    return Scaffold(
      appBar: AppBar(title: Text(isEditing ? 'Editar ${className}' : 'Nuevo ${className}')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Form(
          key: _formKey,
          child: ListView(
            children: [
${fieldsBlock}
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: _save,
                icon: const Icon(Icons.save),
                label: const Text('Guardar'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
`;
}


  function pingScreenDart() {
    return `import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import '../api/api_client.dart';

class PingScreen extends StatefulWidget {
  const PingScreen({super.key});
  @override
  State<PingScreen> createState() => _PingScreenState();
}

class _PingScreenState extends State<PingScreen> {
  String? result;
  String get base => ApiClient().dio.options.baseUrl;

  Future<void> _doPing() async {
    setState(() => result = 'Consultando ...');
    try {
      final res = await ApiClient().dio.get('/ping');
      setState(() => result = 'OK: ' + res.data.toString());
    } on DioException catch (e) {
      setState(() => result = 'DioException: ' + (e.message ?? e.toString()));
    } catch (e) {
      setState(() => result = 'Error: ' + e.toString());
    }
  }

  @override
  void initState() {
    super.initState();
    _doPing();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Ping API')),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Base URL: ' + base),
            const SizedBox(height: 8),
            ElevatedButton(onPressed: _doPing, child: const Text('Probar /api/ping')),
            const SizedBox(height: 16),
            Text(result ?? ''),
          ],
        ),
      ),
    );
  }
}
`;
  }

  // ================= normalización =================
  function normalizeInput(input) {
    if (!input) throw new Error('modelo vacío');

    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { throw new Error('model no es JSON válido'); }
    }

    if (input.classes && input.relations) {
      input.classes = input.classes
        .map((c) => ({ ...c, name: toCamel(c.name) }))
        .filter((c) => c.name && (c.attributes?.length > 0) && !isPlaceholderName(c.name))
        .map(ensureId);
      return input;
    }

    const nodes = input.nodeDataArray || [];

    const isClassNode = (n) => {
      const cat = (n.category || '').toLowerCase();
      return cat === 'class' || n.type === 'class' || n.isClass === true || n.kind === 'class' || hasAnyAttributeLike(n);
    };

    const cls = nodes
      .filter(isClassNode)
      .map((n) => {
        const name = toCamel(n.name);
        const attributes = extractAttributesFromNode(n);
        return { name, attributes };
      })
      .filter((c) => c.name && (c.attributes?.length > 0) && !isPlaceholderName(c.name))
      .map(ensureId);

    return { classes: cls, relations: [] };

    function ensureId(c) {
      const hasId = (c.attributes || []).some((a) => a.id);
      if (!hasId) {
        c.attributes = [
          { name: 'id', type: 'long', id: true, nullable: true },
          ...(c.attributes || []),
        ];
      } else {
        c.attributes = c.attributes.map((a) => (a.id ? { ...a, nullable: true } : a));
      }
      return c;
    }
    function hasAnyAttributeLike(node) {
      const candidates = [
        'attributes','fields','members','attrs','columns','properties','textAttributes',
        'text','body','content','notes','description','label','value'
      ];
      return candidates.some((k) => node[k] != null);
    }
    function extractAttributesFromNode(n) {
      const arr = n.attributes || n.fields || n.members || n.attrs || n.columns || n.properties || n.textAttributes;
      if (Array.isArray(arr) && arr.some((x) => x && typeof x === 'object')) {
        return arr
          .map((a) => {
            const name = (a.name || a.nombre || a.field || a.key || '').trim();
            if (!name) return null;
            const type = (a.type || a.tipo || 'string').toString();
            const isId = a.id === true || /^id$/i.test(name);
            const nullable = isId ? true : (a.required === true ? false : (a.nullable ?? true));
            const unique = !!a.unique;
            return { name, type, id: isId, nullable, unique };
          })
          .filter(Boolean);
      }
      const txt = String(n.text || n.body || n.description || '')
        .split(/\r?\n|,|;|\t/)
        .map((s) => s.trim());
      const out = [];
      for (const line of txt) {
        const m = line.match(/^([A-Za-z_]\w*)\s*:\s*([A-Za-z_][\w<>.]*)/);
        if (!m) continue;
        const name = m[1];
        const type = m[2];
        out.push({
          name,
          type,
          id: /^id$/i.test(name),
          nullable: /^id$/i.test(name) ? true : true,
          unique: false,
        });
      }
      return out;
    }
    function isPlaceholderName(name) {
      const s = String(name || '').toLowerCase();
      return s === 'clase' || s === 'class';
    }
    function toCamel(s) {
      return String(s || '')
        .replace(/[_\s]+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .replace(/\s+/g, '');
    }
  }
}

module.exports = { generateFlutterProject };
