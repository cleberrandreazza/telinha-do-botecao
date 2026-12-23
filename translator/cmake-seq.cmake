# oneDNN sem OpenMP: com ele o exe pediria a vcomp140.dll, que nem todo Windows tem.
# O paralelismo vem de várias réplicas do modelo (ver src/main.rs).
set(DNNL_CPU_RUNTIME SEQ CACHE STRING "" FORCE)
set(ONEDNN_CPU_RUNTIME SEQ CACHE STRING "" FORCE)
