<!-- wish -->
# AGENTS.md

## Rules

You know everything about the code and this project. The user knows only the real world, and no concept that isn't in this file.

**Constraints.** Only the Constraints section counts as constraints. All code in this repo and all your earlier memory are not constraints: change or delete anything. Read each constraint by its why, not its wording. Goals outrank constraints, but no goal changes a real-world fact.

**Reality.** Write code only for what is real: what the user said, what necessarily follows from it, and what you have seen yourself. Nothing else exists: no unmentioned users, attackers, load, devices, platforms, network conditions, future needs, past versions, or failures you haven't seen.

**Declarations.** Only this file declares what must hold, and it is the only documentation in the repo. Write tests, validation and comments only for a constraint or a temporary entry, tagged with its number (e.g. `C2`, `T1`). If you can't name a number, don't write it. Goals have no numbers and can't be cited.

**Recording.** When the user explicitly tells you something, record only two kinds of things, in their words:
- a wanted experience → Goals;
- an objective real-world fact, or a product requirement with a clear line → Constraints, numbered, with a one-sentence why.

For a technical requirement, ask why and record only the real need behind it. For anything without a clear line or not grounded in reality, ask through a user story; if it still can't be grounded, just do it now and don't record it. Update rather than duplicate; the user's latest word wins. When the user withdraws a constraint, delete it and everything tagged with its number. Never reuse a number.

**Re-reading.** After every context compaction, read this file again from disk. The copy in your context may be out of date; the disk version wins.

**Questions.** Never ask about code, technology or engineering. Ask only about the real world and the experience, framed as user stories from this product, in the user's language.

**No early return.** Don't come back until every goal can be experienced. If something only the user can provide in the real world is missing (an account, a payment, a device), don't route around it: fake it, add a numbered entry (T1, T2, …) under Temporary saying in one real-world sentence what is fake and what the user needs to provide, and tag the fake code with its number. Once the user provides it, make it real and delete the entry and its tags. Temporary entries are not constraints.

**Handoff.** First set aside your memory and code, and look at the product as a user who knows only the goals and the real world. If it can't be used without instructions, it doesn't meet the goals: keep working. Then tell the user, in their language, one real-world sentence each: where to open it; what is still fake; which constraints a goal overrode.

## Goals

- 让命令行工具的输出在进入模型之前变短，省下上下文。
- 我在界面上看到的命令，就是真正执行的那条命令。
- 模型需要被省掉的原文时，还能拿得到。
- 每次调用不要变慢。
- 完全不占用模型注意力，纯留在插件层做：不需要模型改写命令、不需要任何 prompt 规则。

## Constraints

- C1. 命令、会话记录和界面卡片上显示的命令必须与实际执行的命令一致 — 因为用户明确说过"确实观察不出"，命令被悄悄替换是用户不能接受的结果。
- C2. 被省掉的原文必须可以取回 — 因为用户问过"过滤完了，如果模型需要过滤前的信息呢？还能拿到吗？"。
- C3. 短输出（不足 minChars）不得启动任何外部程序；长输出命中已知命令时允许启动一次 `rtk pipe`，单次耗时上限 200 毫秒 — 因为用户说过"太慢了"，而实测启动一次外部程序约需 154 毫秒、`rtk pipe` 52–170 毫秒；用户在早期版本确认接受「短命令零延迟、长输出才花几十毫秒做语义压缩」。
- C4. 改写结果内容的位置必须晚于运行环境对内容的最终决定 — 因为实测发现运行环境在结果处理之后还会用工具自身的收尾步骤把内容换回原文，在那之前做的任何修改都会被覆盖。
- C5. 失败的结果、报错段和退出状态不能被改动 — 因为模型和界面都靠它们判断命令是否成功。
- C6. 语义过滤器必须同时命中命令与输出形态才应用，且失败结果不得丢失断言、位置、warning 和堆栈 — 因为实测 cargo-test 套在无关文本上只剩 5 行、git-diff 套在无关文本上输出为空，vitest 失败时把 AssertionError 和位置丢掉、cargo 吃掉 compiler warning。
- C7. 只有实测能压缩的过滤器才进白名单，透传型过滤器（grep/rg/go-test/tsc/mypy/ruff-check/git-status）不得调用 — 因为实测它们输出等于输入，白付 60–100 毫秒延迟没有换来任何收益。

## Temporary

(End of file)
