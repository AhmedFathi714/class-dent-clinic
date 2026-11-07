# Class Dent Release Candidate Checklist

استخدم الخطوات دي قبل اعتماد أي QA candidate وقبل كل Commit. الـchecks تقرأ الملفات فقط ولا تعمل autoformat أو تغيّر الـstaging.

## إعداد الـGit hook مرة واحدة لكل clone

```bash
./scripts/setup-git-hooks.sh
```

الأمر يضبط `core.hooksPath=.githooks` داخل الـrepository المحلي فقط. الـpre-commit hook يشغّل:

```bash
git diff --cached --check
```

ممنوع استخدام `--no-verify` لتجاوز الـhook.

## قبل اعتماد QA candidate

1. ثبّت allowlist دقيقة للملفات المطلوبة، وراجع `git status --short`.
2. أضف كل ملفات الـallowlist، بما فيها الملفات الجديدة Untracked، باستخدام paths صريحة:

   ```bash
   git add -- path/to/file-a path/to/file-b
   ```

   لا تستخدم `git add .` أو `git add -A` في release candidates.
3. طابق staged paths مع الـallowlist وراجع المحتوى:

   ```bash
   git diff --cached --name-status
   git diff --cached --stat
   git diff --cached
   ```

4. افحص الـcandidate كاملة بعد دخول الملفات الجديدة للـindex:

   ```bash
   git diff HEAD --check
   git diff --cached --check
   ```

5. احسب SHA-256 manifest والـcandidate fingerprint من **staged blobs نفسها** بعد نجاح الفحصين. لا تعتمد fingerprint محسوبة قبل staging لملفات Untracked.
6. راجع عدم وجود `.env` أو secrets أو screenshots أو QA evidence أو build/test output ضمن staged paths.
7. سجّل allowlist والـmanifest والـfingerprint ونتائج الفحوص في Independent QA evidence.

لو سياسة المهمة تشترط ترك الـcandidate بدون staging، أزل staging فقط بعد تسجيل الدليل. عند إعادة staging للـCommit، طابق نفس allowlist والـstaged SHA-256 manifest ثم أعد `git diff --cached --check`.

## قبل الـCommit المحلي

1. تحقق من branch وparent HEAD المتوقعين.
2. Stage للـallowlist المعتمدة فقط.
3. طابق staged paths والـSHA-256 manifest مع QA evidence.
4. شغّل:

   ```bash
   git diff HEAD --check
   git diff --cached --check
   ```

5. نفّذ الـCommit بدون `--no-verify`، ثم راجع commit paths و`git status --short`.

## اختبار الحماية

```bash
./scripts/test-pre-commit-whitespace.sh
```

الاختبار ينشئ Git repository مؤقتة، ويثبت أن trailing whitespace في staged content تمنع الـCommit، وأن المحتوى المصحح يمر.
