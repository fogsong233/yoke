.text
.global _start
.type _start,%function
_start:
    ldr w0, [sp]
    add x1, sp, #8
    bl Py_BytesMain
    mov x8, #94
    svc #0
