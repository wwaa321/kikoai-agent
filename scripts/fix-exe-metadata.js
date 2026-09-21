import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 定义所有可能的 exe 输出路径
const possibleExePaths = [
  path.join(__dirname, '..', 'release', 'win-unpacked', 'KikoAI Plus.exe'),
];

const rceditPath = path.join(__dirname, '..', 'rcedit.exe');

// 检查 rcedit.exe 是否存在
if (!fs.existsSync(rceditPath)) {
  console.log('❌ rcedit.exe 不存在，请先下载');
  console.log('下载地址: https://github.com/electron/rcedit/releases');
  process.exit(1);
}

// 查找存在的 exe 文件
const exePaths = possibleExePaths.filter(p => fs.existsSync(p));

if (exePaths.length === 0) {
  console.log('❌ 可执行文件不存在，跳过元数据修改');
  console.log('检查的路径:');
  possibleExePaths.forEach(p => console.log(`  - ${p}`));
  process.exit(0);
}

console.log('📝 正在修改 exe 文件元数据...');
console.log(`找到 ${exePaths.length} 个可执行文件:`);
exePaths.forEach(p => console.log(`  - ${p}`));

const metadata = {
  FileDescription: 'KikoAI Plus',
  ProductName: 'KikoAI Plus',
  CompanyName: 'MOAONO.COM',
  OriginalFilename: 'KikoAI Plus.exe',
  InternalName: 'KikoAI Plus',
  LegalCopyright: 'Copyright (C) 2026 MOAONO.COM. All rights reserved.',
};

let successCount = 0;
let failCount = 0;

for (const exePath of exePaths) {
  console.log(`\n处理: ${exePath}`);
  try {
    for (const [key, value] of Object.entries(metadata)) {
      execSync(`"${rceditPath}" "${exePath}" --set-version-string "${key}" "${value}"`, {
        stdio: 'pipe',
      });
    }
    console.log('  ✅ 元数据修改成功！');
    successCount++;
  } catch (error) {
    console.error('  ❌ 元数据修改失败:', error.message);
    failCount++;
  }
}

console.log(`\n📊 处理完成: 成功 ${successCount} 个, 失败 ${failCount} 个`);

if (failCount > 0) {
  process.exit(1);
}
