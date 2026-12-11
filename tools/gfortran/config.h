/* Minimal hand-written config.h for building a 3-symbol libgfortran.so.3
   subset with the Android NDK (aarch64, API 24, bionic libc).

   Only features that matter for intrinsics/etime.c and
   intrinsics/string_intrinsics.c are configured.  Values reflect what
   bionic provides.  */

#ifndef GFORTRAN_CONFIG_H
#define GFORTRAN_CONFIG_H 1

#define PACKAGE_NAME "GNU Fortran Runtime Library"
#define PACKAGE_TARNAME "libgfortran"
#define PACKAGE_VERSION "4.9.4"
#define PACKAGE_STRING "GNU Fortran Runtime Library 4.9.4"
#define PACKAGE_BUGREPORT ""
#define PACKAGE_URL ""

/* GCC attributes used by libgfortran.h to build the internal/export
   symbol pairs (iexport_proto / iexport).  */
#define HAVE_ATTRIBUTE_VISIBILITY 1
#define HAVE_ATTRIBUTE_ALIAS 1

/* Headers available in bionic.  */
#define STDC_HEADERS 1
#define HAVE_COMPLEX_H 1
#define HAVE_MATH_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_STRINGS_H 1
#define HAVE_UNISTD_H 1
#define HAVE_SYS_TYPES_H 1
#define HAVE_SYS_TIME_H 1
#define HAVE_SYS_RESOURCE_H 1
#define HAVE_FENV_H 1
#define HAVE_FLOATINGPOINT_H 1

#define HAVE_INTPTR_T 1
#define HAVE_UINTPTR_T 1
#define HAVE_PTRDIFF_T 1

/* Runtime facilities used by the ETIME helper.  getrusage() is
   available in bionic and gives per-process user/system CPU time.  */
#define HAVE_GETRUSAGE 1
#define HAVE_GETTIMEOFDAY 1
#define HAVE_CLOCK_GETTIME 1
#define HAVE_TIMES 1
#define HAVE_SYS_TIMES_H 1
#define HAVE_SYS_PARAM_H 1
#define HAVE_LOCALTIME_R 1
#define HAVE_GMTIME_R 1
#define HAVE_STRERROR_R 1
#define HAVE_STRTOK_R 1
#define HAVE_MKSTEMP 1

/* stdio / stdlib bits referenced by libgfortran.h and c99_protos.h.  */
#define HAVE_SNPRINTF 1
#define HAVE_VSNPRINTF 1
#define HAVE_STRTOF 1
#define HAVE_STRTOLD 1

/* Do NOT define HAVE_FLOAT128, HAVE_GFC_REAL_10 or HAVE_GFC_REAL_16.
   Do NOT define HAVE_IEEEFP_H (no <ieeefp.h> on bionic).  */

#endif /* GFORTRAN_CONFIG_H */
